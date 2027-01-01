import type {
  AnswerProgress,
  ReminderProgress,
  ReplyLogLine,
  WaitingLetter,
  WentLine,
} from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import { readHistoryLine } from './history-line.js';
import { flag, isRecord, isString, isStrings, own, type JsonRecord } from './json.js';
import type { RequestView, UpstreamStateView } from './state-view.js';

export interface FollowUps {
  readonly answer: AnswerProgress;
  readonly reminder: ReminderProgress;
}

/**
 * Tells what became of a request's newest answer and of its reminder. The state of a request does not:
 * upstream says `answered` and sets `reminded` when it writes them, and leaves both as they are when
 * they never go. So `waiting` tells what a send would take, and the history what it took.
 */
export function followUpReader(
  state: JsonRecord,
  view: UpstreamStateView,
  waiting: readonly WaitingLetter[],
): (request: RequestView) => FollowUps {
  const outlook = reminderOutlook(state);
  /** The requests with such a follow-up in the queue: those that a send takes, and all. */
  const refsWith = (isIt: (label: string) => boolean): Queue => ({
    sendable: new Set(waiting.filter((it) => isIt(it.followUp ?? '')).map(({ ref }) => ref)),
    all: new Set(view.queuedMail.filter(({ label }) => isIt(label)).map(({ ref }) => ref)),
  });
  const answers = refsWith((label) => label.startsWith('answer-'));
  const reminders = refsWith((label) => label === 'reminder');
  return (request) => ({
    answer: answerOf(request, answers),
    reminder: reminderOf(request, reminders, outlook),
  });
}

interface Queue {
  readonly sendable: ReadonlySet<string>;
  readonly all: ReadonlySet<string>;
}

function answerOf({ ref, state, log }: RequestView, queue: Queue): AnswerProgress {
  if (queue.sendable.has(ref)) return 'queued';
  const newest = newestEvent(log, ANSWER_EVENTS);
  // Upstream writes an answer also when it has no address for it, and then puts it nowhere.
  if (queue.all.has(ref) || newest === 'written') return 'not_sent';
  return newest ?? (state === 'answered' ? 'unknown' : 'not_sent');
}

/** What upstream does about a reminder for a request, whether or not one is written. */
type Outlook = 'reminds' | 'cannot' | 'does no more';

function reminderOf(
  request: RequestView,
  queue: Queue,
  outlookFor: (request: RequestView) => Outlook,
): ReminderProgress {
  const { ref, remindedAt, dueAt, log, state, formPrevious } = request;
  if (queue.sendable.has(ref)) return 'queued';
  if (queue.all.has(ref)) return 'none';
  const outlook = outlookFor(request);
  if (remindedAt === undefined) {
    return outlook === 'reminds' && dueAt !== undefined ? 'not_written' : 'none';
  }
  switch (newestEvent(log, REMINDER_EVENTS)) {
    case 'sent':
      return outlook === 'does no more' ? 'no_further' : 'sent';
    case 'on the forms page': {
      // Upstream leaves `form_previous` behind when a reply takes the request out of these two states.
      const isOnHold = state === 'form_blocked' || state === 'form_followup';
      const waits = state === 'form' || (isOnHold && formPrevious === 'form');
      if (outlook === 'does no more') return 'none';
      return waits ? 'queued' : 'never_went';
    }
    default:
      return 'unknown';
  }
}

/** The places that upstream has a list of brokers of its own for (`regions.PLACES`). */
const PLACES_WITH_OWN_LIST = new Set<unknown>(['china', 'hong_kong', 'macao', 'taiwan']);

/**
 * As `tracker.chase` picks the requests to remind about. Some of its rules by region (`regions.allowed`)
 * need data that is not in the record, so it can say that a reminder will come when none does.
 */
function reminderOutlook(state: JsonRecord): (request: RequestView) => Outlook {
  const skip = own(state, 'skip') ?? [];
  if (!isStrings(skip)) throw new DamagedStateError('its list of skipped brokers is not one');
  const skipped = new Set(skip);
  const brokers = own(state, 'brokers');
  const profile = own(state, 'profile');
  const place = isRecord(profile) ? own(profile, 'place') : undefined;
  const ownList = PLACES_WITH_OWN_LIST.has(place) ? place : '';

  const known = new Map<string, { readonly isOff: boolean; readonly route: Route }>();
  const brokerOf = (key: string): { readonly isOff: boolean; readonly route: Route } => {
    let found = known.get(key);
    if (found === undefined) {
      const broker = isRecord(brokers) ? own(brokers, key) : undefined;
      // Upstream itself stops at a request to a broker that it does not have.
      found = isRecord(broker)
        ? {
            isOff: skipped.has(key) || flag(broker, 'left_out', 'a broker'),
            route: routeTo(broker),
          }
        : { isOff: true, route: 'none' };
      known.set(key, found);
    }
    return found;
  };

  return ({ brokerKey, extra }) => {
    const { isOff, route } = brokerOf(brokerKey);
    // Requests stay in the list that they were written from.
    if (isOff || (own(extra, 'regional_place') ?? '') !== ownList) return 'does no more';
    const hasForm = route === 'form' || namesForm(own(extra, 'form_url'));
    return route === 'email' || hasForm ? 'reminds' : 'cannot';
  };
}

/** How a reminder reaches a broker. Without an address, it becomes a form for the person to submit. */
type Route = 'email' | 'form' | 'none';

function routeTo(broker: JsonRecord): Route {
  if (own(broker, 'email')) return 'email';
  return ['rights_url', 'website'].some((key) => isWebAddress(own(broker, key))) ? 'form' : 'none';
}

/** The form that a broker named in a reply. Upstream does not use one that the mail cut short. */
const namesForm = (url: unknown): boolean => isString(url) && url !== '' && !url.includes('…');

/** As `addresses.web_address`: many brokers are listed with `www.` and no `https://`. */
function isWebAddress(value: unknown): boolean {
  if (!isString(value)) return false;
  const url = value.trim();
  return (
    /^https?:\/\/[^\s"<>]+$/i.test(url) ||
    /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:[;,.]*|[/?#][^\s"<>]*)$/i.test(url)
  );
}

/** What the lines of the history mean for one kind of follow-up, by how they begin. */
type Events<Event extends string> = readonly (readonly [RegExp, Event])[];

const ANSWER_EVENTS: Events<'written' | 'sent' | 'set_aside'> = [
  [/^Answer written \(/, 'written'],
  [/^Asked (?:them to search by name|about the remaining email)/, 'written'],
  [/^Answer [\w ]+ sent\.$/, 'sent'],
  [/^Answer [\w ]+ set aside, not sent\.$/, 'set_aside'],
];

const REMINDER_EVENTS: Events<'written' | 'on the forms page' | 'sent' | 'set_aside'> = [
  [/^Reminder written\.$/, 'written'],
  [/^Reminder placed on your forms page\.$/, 'on the forms page'],
  [/^Reminder sent\.$/, 'sent'],
  [/^Reminder form submitted\. /, 'sent'],
  [/^Reminder set aside, not sent\.$/, 'set_aside'],
];

const DAY = /^\S+ {2}/;
const FOLLOW_UP_SENT = /^(?:Answer [\w ]+|Reminder|Final notice) sent\.$/;
const REQUEST_SENT = /^(?:Sent|Form submitted|Reminder form submitted)\. /;

/** The last of these events in the history. `unknown` if upstream only says that it was sent. */
function newestEvent<Event extends string>(
  log: readonly string[],
  events: Events<Event>,
): Event | 'unknown' | undefined {
  const lines = log.map((line) => line.replace(DAY, ''));
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at] ?? '';
    const event = events.find(([words]) => words.test(line))?.[1];
    if (event === undefined) continue;
    return FOLLOW_UP_SENT.test(line) && wasRecordedAlong(lines, at) ? 'unknown' : event;
  }
  return undefined;
}

/**
 * When the first letter or the form of a request goes, upstream records all that waits for it as sent
 * too, whether it went or not. What really went has a line of its own before that, or one that says
 * that it was written after it.
 */
function wasRecordedAlong(lines: readonly string[], at: number): boolean {
  let before = at - 1;
  while (before >= 0 && FOLLOW_UP_SENT.test(lines[before] ?? '')) before -= 1;
  return REQUEST_SENT.test(lines[before] ?? '');
}

/** The lines that say that a reply was read, without those for what the person said about a form. */
export function replyLines(log: readonly string[], hasAddress: boolean): readonly ReplyLogLine[] {
  const said = hasAddress ? linesForOwnWords(log) : NO_LINES;
  return log.flatMap((text, line) => {
    const { day, replyKind: kind } = readHistoryLine(text);
    return kind === undefined || said.has(line)
      ? []
      : [{ line, kind, ...(day === undefined ? {} : { day }) }];
  });
}

const NO_LINES: ReadonlySet<number> = new Set();

/**
 * "Their form demands an ID" makes upstream read a demand that it writes itself, when the request went before
 * and the company has an address. It notes a reply for that in the same moment, although none came. Without a
 * letter that went, or without an address, it notes none, and then the next reply is one of the company.
 */
function linesForOwnWords(log: readonly string[]): ReadonlySet<number> {
  const lines = log.map(readHistoryLine);
  return new Set(
    lines.flatMap(({ day, isIdDemandOfForm }, demand) => {
      const went = lines.slice(0, demand).some(({ text }) => REQUEST_SENT.test(text));
      if (!isIdDemandOfForm || !went) return [];
      const reply = lines.findIndex((each, at) => at > demand && each.replyKind !== undefined);
      return lines[reply]?.day === day ? [reply] : [];
    }),
  );
}

/**
 * The lines that say that a letter or a follow-up went. A form that was submitted counts as the first
 * letter: when that goes right after another letter of its request bounced, upstream notes it like this.
 */
export function wentLines(log: readonly string[]): readonly WentLine[] {
  const lines = log.map((line) => line.replace(DAY, ''));
  return lines.flatMap((text, line): WentLine[] => {
    if (REQUEST_SENT.test(text)) return [{ line, what: 'first-letter' }];
    if (!FOLLOW_UP_SENT.test(text) || wasRecordedAlong(lines, line)) return [];
    if (text === 'Reminder sent.') return [{ line, what: 'reminder' }];
    return [{ line, what: text === 'Final notice sent.' ? 'final-notice' : 'answer' }];
  });
}
