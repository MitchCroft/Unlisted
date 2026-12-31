import { isEventRequest, type EventKind } from '../events/events.js';
import type { Happened } from '../events/raise-events.js';
import type { RequestRef } from '../ids.js';
import type { JobKind } from '../jobs/job.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type { LetterId, WaitingLetter } from '../ports/upstream.js';
import type { KnownRequest } from '../requests/request.js';

/**
 * What a person is told of the difference between two states of their requests, with one event for each
 * kind. Each change is in it once: what was so before is not told again.
 *
 * - `before` is undefined when nothing was known of the person. Then everything is new to the app and
 *   nothing of it is news.
 * - A request that was damaged in `before` is left out, because nobody can say what is new about it.
 * - `by` is the job that made the difference, if that is known. What a person did by hand is not told as
 *   sent by the app. That a final notice went is told only of a job that sends, because the record looks
 *   the same when it was set aside.
 *
 * What a company wrote is not told here. The job that reads mail knows that (`JobResult.happened`).
 */
export function whatHappened(
  before: StoredRequests | undefined,
  after: Pick<StoredRequests, 'requests' | 'waiting'>,
  by?: JobKind,
): readonly Happened[] {
  if (before === undefined) return [];
  const news = new News();
  const known = new Map(before.requests.map((request) => [request.ref, request]));
  const isNews = newsAfterDamage(before, known);
  const waited = new Set(before.waiting.map(nameOf));
  const waits = new Set(after.waiting.map(nameOf));
  const lettersMayBeNew = before.damaged.waiting.every(({ ref }) => ref !== undefined);
  const newLetters = lettersMayBeNew
    ? after.waiting.filter((letter) => isNews(letter.ref) && !waited.has(nameOf(letter)))
    : [];
  for (const letter of newLetters) tellOfLetter(news, letter);
  for (const now of after.requests) {
    if (isNews(now.ref)) tellOfRequest(news, known.get(now.ref), now);
  }
  if (by === 'act') return news.all();

  for (const now of after.requests) {
    if (!isNews(now.ref) || now.via === 'form') continue;
    const was = known.get(now.ref);
    const first = nameOf({ ref: now.ref });
    // A letter that goes again keeps the time of the first one.
    const isAnother = was?.sentAt === undefined || (waited.has(first) && !waits.has(first));
    if (now.sentAt !== undefined && now.state !== 'draft' && isAnother) {
      news.add('batch_sent', 'firstLetters', now.ref);
    }
    if (now.answer === 'sent' && was?.answer !== 'sent') {
      news.add('batch_sent', 'answers', now.ref);
    }
    if (now.reminder === 'sent' && was?.reminder !== 'sent') {
      news.add('batch_sent', 'reminders', now.ref);
    }
  }
  if (by === 'send_approved' || by === 'chase') {
    const there = new Set(after.requests.map(({ ref }) => ref));
    for (const letter of before.waiting) {
      const isGone = there.has(letter.ref) && !waits.has(nameOf(letter));
      if (letter.kind === 'final-notice' && isGone && isNews(letter.ref)) {
        news.add('batch_sent', 'finalNotices', letter.ref);
      }
    }
  }
  return news.all();
}

/** Whether something about a request can be told as new. */
function newsAfterDamage(
  { damaged }: StoredRequests,
  known: ReadonlyMap<RequestRef, KnownRequest>,
): (ref: RequestRef) => boolean {
  const refs = new Set([...damaged.requests, ...damaged.waiting].map(({ ref }) => ref));
  // Without `saved`, the reference itself may be what is wrong. Then any request that is not known can
  // be that one.
  const anyOther = damaged.requests.some(({ ref, saved }) => ref === undefined || !saved);
  return (ref) => !refs.has(ref) && (known.has(ref) || !anyOther);
}

function tellOfLetter(news: News, { ref, kind, followUp }: WaitingLetter): void {
  switch (kind) {
    case 'first-letter':
      news.add('letters_ready', 'firstLetters', ref);
      break;
    case 'reminder':
      news.add('request_overdue', 'requests', ref);
      break;
    case 'final-notice':
      news.add('final_notice_due', 'requests', ref);
      break;
    case 'answer':
    case 'other':
      if (followUp === 'answer-wants_id') news.add('action_needed', 'identity', ref);
      else if (followUp === 'answer-wants_details') news.add('action_needed', 'details', ref);
      else news.add('letters_ready', 'answers', ref);
  }
}

/** What a request itself says, as some of it comes without a letter, such as a form. */
function tellOfRequest(news: News, was: KnownRequest | undefined, now: KnownRequest): void {
  const { ref } = now;
  const isNew = (test: (request: KnownRequest) => boolean): boolean =>
    test(now) && !(was !== undefined && test(was));
  // A reminder that was written and sent in one job is told as well.
  const isOverdue = isNew(({ reminder }) => reminder === 'queued' || reminder === 'sent');
  if (isOverdue) news.add('request_overdue', 'requests', ref);
  if (isNew(({ state }) => state === 'refused')) news.add('final_notice_due', 'requests', ref);
  if (isNew(needsForm) && !isOverdue) news.add('action_needed', 'forms', ref);
  if (isNew(({ state }) => state === 'id_wall')) news.add('action_needed', 'identity', ref);
  if (isNew(({ state }) => state === 'bounced')) news.add('action_needed', 'notDelivered', ref);
  if (isNew(lacksAnswer)) news.add('action_needed', 'unclear', ref);
}

const needsForm = ({ state, via }: KnownRequest): boolean =>
  state === 'form' || state === 'form_blocked' || (state === 'draft' && via === 'form');
const lacksAnswer = ({ state, answer }: KnownRequest): boolean =>
  state === 'answered' && (answer === 'not_sent' || answer === 'unknown');

const nameOf = ({ ref, followUp }: LetterId): string => JSON.stringify([ref, followUp ?? null]);

/** The lists of each kind, each request once in each of them. */
class News {
  private readonly lists = new Map<EventKind, Map<string, Set<RequestRef>>>();

  add<Kind extends EventKind>(
    kind: Kind,
    name: Exclude<keyof Extract<Happened, { readonly kind: Kind }>['payload'], 'reason'> & string,
    ref: RequestRef,
  ): void {
    // Upstream makes no other ones. An event could not hold it, and all the others would be lost with it.
    if (!isEventRequest(ref)) return;
    const lists = this.lists.get(kind) ?? new Map<string, Set<RequestRef>>();
    this.lists.set(kind, lists.set(name, (lists.get(name) ?? new Set()).add(ref)));
  }

  all(): readonly Happened[] {
    return [...this.lists].map(([kind, lists]): Happened => {
      const payload = Object.fromEntries([...lists].map(([name, refs]) => [name, [...refs]]));
      return { kind, payload };
    });
  }
}
