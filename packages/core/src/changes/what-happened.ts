import { isEventRequest } from '../events/events.js';
import type { Happened } from '../events/raise-events.js';
import type { RequestRef } from '../ids.js';
import type { StoredRequests } from '../ports/request-repository.js';
import type { LetterId, WaitingLetter } from '../ports/upstream.js';
import { whatReplyNeeds } from '../replies/reply.js';
import type { ReadRequests, WhatWent } from '../requests/from-record.js';
import { NOTHING_KEPT_BACK, withoutKeptBack, type KeptBack } from '../requests/kept-back.js';
import { whyNoLongerHandled, whyNothingToDo } from '../requests/no-longer-handled.js';
import type { KnownRequest } from '../requests/request.js';
import { keptBackFor } from '../requests/status-of.js';

/**
 * What a person is told of the difference between two states of their requests, with one event for each
 * kind. Each change is in it once: what was so before is not told again.
 *
 * - `before` is undefined when nothing was known of the person. Then everything is new to the app and
 *   nothing of it is news.
 * - A request that was damaged in `before` is left out, because nobody can say what is new about it.
 * - A letter went only when the record says that it was mailed. One that no longer waits can also have been
 *   refused, set aside, answered before it went, or sent by the person.
 *
 * That a company answered is told by the lines that upstream writes for each reply, so it is told also when
 * the app ended before the job that read the mail had stored anything. Of a request about which something
 * else is told already, such as a letter that answers the company, there is no `reply_received`: that one says
 * that nothing has to be done.
 *
 * A reminder that is kept back is no news: nobody sees it, and it does not go. Nor is what is written for a
 * company that the removal tool sends nothing to any more, or a form that nobody has to fill in.
 */
export function whatHappened(
  before: StoredRequests | undefined,
  after: Pick<ReadRequests, 'requests' | 'waiting' | 'went' | 'replied'>,
  keptBack: KeptBack = NOTHING_KEPT_BACK,
): readonly Happened[] {
  if (before === undefined) return [];
  const news = new News();
  const known = new Map(before.requests.map((request) => [request.ref, request]));
  const isNews = newsAfterDamage(before, known);
  const waited = new Set(before.waiting.map(nameOf));
  const waits = new Set(after.waiting.map(nameOf));
  // The job itself has asked for them at its end (`ListNotCovered`), so these are the ones of now.
  const isNotCovered = (ref: RequestRef): boolean => before.notCovered?.has(ref) === true;
  const lettersMayBeNew = before.damaged.waiting.every(({ ref }) => ref !== undefined);
  const newLetters = lettersMayBeNew
    ? withoutKeptBack(after.waiting, keptBack).filter(
        (letter) => isNews(letter.ref) && !waited.has(nameOf(letter)) && !isNotCovered(letter.ref),
      )
    : [];
  for (const letter of newLetters) tellOfLetter(news, letter);
  for (const now of after.requests) {
    if (!isNews(now.ref)) continue;
    tellOfRequest(news, known.get(now.ref), now, keptBack, isNotCovered(now.ref));
  }
  for (const { noLongerHandled, ref } of after.requests) {
    if (!isNews(ref)) continue;
    const seen = known.get(ref)?.log.length ?? 0;
    const kinds = (after.replied.get(ref) ?? []).flatMap(({ line, kind }) =>
      line >= seen ? [kind] : [],
    );
    const isGone = isNotCovered(ref) || noLongerHandled === 'off-the-list';
    tellOfReplies(news, ref, kinds, isGone);
  }
  for (const { ref } of after.requests) {
    const went = after.went.get(ref);
    if (went === undefined || !isNews(ref)) continue;
    const gone = before.waiting.filter(
      (letter) => letter.ref === ref && !waits.has(nameOf(letter)),
    );
    for (const what of whatWent(known.get(ref), went, gone))
      news.add('batch_sent', SENT[what], ref);
  }
  return news.all();
}

/** What a reply asks for that gets an answer of the removal tool, as far as one goes. */
const ASKS = new Map([
  ['refused', 'unclear'],
  ['wants_id', 'identity'],
  ['wants_details', 'details'],
] as const);

/** After everything else that the same replies led to. */
function tellOfReplies(
  news: News,
  ref: RequestRef,
  kinds: readonly string[],
  /** Nothing goes to the company any more. */
  isGone: boolean,
): void {
  const needs = new Set(kinds.map(whatReplyNeeds));
  if (needs.has('link')) news.add('action_needed', 'links', ref);
  if (needs.has('reading')) news.add('action_needed', 'unclear', ref);
  // No answer goes, so it is for the person, unless it is told already that the company refused twice.
  const asked =
    isGone && !news.isAbout(ref) ? [...ASKS].filter(([kind]) => kinds.includes(kind)) : [];
  for (const [, name] of asked) news.add('action_needed', name, ref);
  if (kinds.length > 0 && !news.isAbout(ref)) news.add('reply_received', 'requests', ref);
}

type What = WhatWent['wentLines'][number]['what'];

const SENT = {
  'first-letter': 'firstLetters',
  answer: 'answers',
  reminder: 'reminders',
  'final-notice': 'finalNotices',
} as const satisfies Record<What, string>;

/** Which letters of a request were mailed since. `gone` are those that waited before and do not now. */
function whatWent(
  was: KnownRequest | undefined,
  { letterIds, wentLines }: WhatWent,
  gone: readonly WaitingLetter[],
): readonly What[] {
  const seen = was?.lastLetterId === undefined ? -1 : letterIds.lastIndexOf(was.lastLetterId);
  const mailed = letterIds.length - 1 - seen;
  if (mailed === 0) return [];
  const told = wentLines
    .filter(({ line }) => line >= (was?.log.length ?? 0))
    .map(({ what }) => what);
  if (mailed <= told.length) return told;
  // Upstream writes no line for a letter that goes when another one of its request came back just before.
  const untold = gone.map(whatOf).filter((what) => !told.includes(what));
  return [...told, ...untold.slice(told.length - mailed)];
}

const whatOf = ({ kind }: WaitingLetter): What => (kind === 'other' ? 'answer' : kind);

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
function tellOfRequest(
  news: News,
  was: KnownRequest | undefined,
  now: KnownRequest,
  keptBack: KeptBack,
  isNotCovered: boolean,
): void {
  const { ref } = now;
  const isNew = (test: (request: KnownRequest) => boolean): boolean =>
    test(now) && !(was !== undefined && test(was));
  // A reminder that was written and sent in one job is told as well.
  const isHidden = (request: KnownRequest): boolean =>
    isNotCovered || keptBackFor(request, { keptBack }) !== undefined;
  const isToDo = (request: KnownRequest): boolean =>
    whyNothingToDo(request, isNotCovered ? 'not-covered' : whyNoLongerHandled(request)) ===
    undefined;
  const isOverdue = isNew(
    (request) =>
      request.reminder === 'sent' || (request.reminder === 'queued' && !isHidden(request)),
  );
  if (isOverdue) news.add('request_overdue', 'requests', ref);
  if (isNew(({ state }) => state === 'refused')) news.add('final_notice_due', 'requests', ref);
  if (isNew((request) => needsForm(request) && isToDo(request)) && !isOverdue)
    news.add('action_needed', 'forms', ref);
  if (isNew(({ state }) => state === 'id_wall')) news.add('action_needed', 'identity', ref);
  if (isNew(({ state }) => state === 'bounced')) news.add('action_needed', 'notDelivered', ref);
  if (isNew((request) => lacksAnswer(request) && isToDo(request)))
    news.add('action_needed', 'unclear', ref);
}

const needsForm = ({ state, via }: KnownRequest): boolean =>
  state === 'form' || state === 'form_blocked' || (state === 'draft' && via === 'form');
const lacksAnswer = ({ state, answer }: KnownRequest): boolean =>
  state === 'answered' && (answer === 'not_sent' || answer === 'unknown');

const nameOf = ({ ref, followUp }: LetterId): string => JSON.stringify([ref, followUp ?? null]);

/** The lists of each kind, each request once in each of them. */
class News {
  private readonly lists = new Map<Happened['kind'], Map<string, Set<RequestRef>>>();

  add<Kind extends Happened['kind']>(
    kind: Kind,
    name: Exclude<keyof Extract<Happened, { readonly kind: Kind }>['payload'], 'reason'> & string,
    ref: RequestRef,
  ): void {
    // Upstream makes no other ones. An event could not hold it, and all the others would be lost with it.
    if (!isEventRequest(ref)) return;
    const lists = this.lists.get(kind) ?? new Map<string, Set<RequestRef>>();
    this.lists.set(kind, lists.set(name, (lists.get(name) ?? new Set()).add(ref)));
  }

  isAbout(ref: RequestRef): boolean {
    return [...this.lists.values()].some((lists) =>
      [...lists.values()].some((its) => its.has(ref)),
    );
  }

  all(): readonly Happened[] {
    return [...this.lists].map(([kind, lists]): Happened => {
      const payload = Object.fromEntries([...lists].map(([name, refs]) => [name, [...refs]]));
      return { kind, payload };
    });
  }
}
