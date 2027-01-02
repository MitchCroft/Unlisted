import type { PersonId, RequestRef } from '../ids.js';
import { asJobFailure, type JobFailure } from '../jobs/job-failure.js';

export type EventSeverity = 'info' | 'warning' | 'critical';

/** Event kinds and their default severities, from docs/design.md (Notifications, Events). */
export const EVENT_SEVERITY = {
  letters_ready: 'info',
  action_needed: 'warning',
  reminder_ready: 'warning',
  reply_received: 'info',
  request_overdue: 'warning',
  batch_sent: 'info',
  final_notice_due: 'warning',
  credentials_failed: 'critical',
  job_failed: 'warning',
  /** Only for admins, whether or not they may see the person. See `HoldMessages`. */
  work_on_hold: 'critical',
  weekly_digest: 'info',
} as const satisfies Record<string, EventSeverity>;

export type EventKind = keyof typeof EVENT_SEVERITY;

export const isEventKind = (value: unknown): value is EventKind =>
  typeof value === 'string' && Object.hasOwn(EVENT_SEVERITY, value);

/** What goes to a channel outside the app until the person chooses: what needs them. */
export const KINDS_SENT_OUTSIDE: readonly EventKind[] = Object.keys(EVENT_SEVERITY)
  .filter(isEventKind)
  .filter((kind) => EVENT_SEVERITY[kind] !== 'info');

const LETTERS = ['firstLetters', 'answers', 'reminders', 'finalNotices'] as const;

/**
 * Everything that an event can say besides its kind: which requests it is about, in lists with these
 * names. A list holds upstream's references and nothing else. So no event can hold anything of a letter
 * or a reply, an address or a name, whatever a caller passes on by mistake. Only `job_failed` has more: a
 * `reason`, which is a word from `JOB_FAILURES`, and whether the app began the job `byItself`, and `work_on_hold` says when that is `over`.
 *
 * Whoever may see the person finds the name of the company and what is to do now with the reference. A
 * feature that has to say more adds a name here, and never a form for text.
 */
export const EVENT_REQUESTS = {
  letters_ready: LETTERS,
  /** By what the company wants, or what is wrong with its answer. */
  action_needed: ['forms', 'identity', 'details', 'links', 'unclear', 'notDelivered'],
  reminder_ready: ['requests'],
  reply_received: ['requests'],
  request_overdue: ['requests'],
  batch_sent: LETTERS,
  final_notice_due: ['requests'],
  credentials_failed: [],
  job_failed: [],
  work_on_hold: [],
  weekly_digest: [],
} as const satisfies Record<EventKind, readonly string[]>;

type Requests<Kind extends EventKind> = Readonly<
  Partial<Record<(typeof EVENT_REQUESTS)[Kind][number], readonly RequestRef[]>>
>;
interface Reason {
  /** Left out in messages from before the app noted reasons. */
  readonly reason?: JobFailure;
  /** It was a job of the daily round, so nobody has to start it again. */
  readonly byItself?: true;
}

interface Over {
  /** The work goes on, so the next time that it stops is another one. */
  readonly over?: true;
}

export type EventPayload<Kind extends EventKind = EventKind> = Requests<Kind> &
  ('job_failed' extends Kind ? Reason : unknown) &
  ('work_on_hold' extends Kind ? Over : unknown);

export interface AppEvent {
  readonly kind: EventKind;
  readonly severity: EventSeverity;
  readonly personId: PersonId;
  readonly occurredAt: Date;
  readonly payload: EventPayload;
}

export function newEvent<Kind extends EventKind>(
  kind: Kind,
  personId: PersonId,
  occurredAt: Date,
  payload?: EventPayload<Kind>,
): AppEvent {
  return { kind, severity: EVENT_SEVERITY[kind], personId, occurredAt, payload: payload ?? {} };
}

/** An event that could hold something personal, or that says nothing. The message repeats nothing. */
export class EventError extends Error {
  override readonly name = 'EventError';

  constructor() {
    super(
      'An event can hold only references of requests, in the lists that EVENT_REQUESTS has for its ' +
        'kind, why a job failed, and that work goes on again. If there are any lists, one has to have a request in it',
    );
  }
}

/** Such as `req-549c0580`. */
const REFERENCE = /^req-[0-9a-f]{8}$/;
/** Whether an event can name this request. */
export const isEventRequest = (value: unknown): value is RequestRef =>
  typeof value === 'string' && REFERENCE.test(value);
const isList = (value: unknown): value is readonly RequestRef[] =>
  Array.isArray(value) && value.every(isEventRequest);
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const namesFor = (kind: EventKind): readonly string[] => EVENT_REQUESTS[kind];
const isReason = (kind: EventKind, name: string): boolean =>
  kind === 'job_failed' && name === 'reason';
const isByItself = (kind: EventKind, name: string): boolean =>
  kind === 'job_failed' && name === 'byItself';
const isOver = (kind: EventKind, name: string): boolean =>
  kind === 'work_on_hold' && name === 'over';

/**
 * Throws an `EventError` for a payload with anything but references under the names of its kind and the
 * reason of a failed job, and for one that names no request although its kind is about some. Every
 * `EventRepository` calls it before it saves an event, so no caller can go around it.
 */
export function checkEvent(event: Pick<AppEvent, 'kind' | 'payload'>): void {
  // Whatever its type says.
  const { kind, payload }: Record<'kind' | 'payload', unknown> = event;
  if (!isEventKind(kind) || !isObject(payload)) throw new EventError();
  const names = namesFor(kind);
  const isAllowed = Object.entries(payload).every(([name, its]) =>
    isReason(kind, name)
      ? asJobFailure(its) === its
      : isOver(kind, name) || isByItself(kind, name)
        ? its === true
        : names.includes(name) && isList(its),
  );
  const saysEnough = names.length === 0 || requestsIn(payload).length > 0;
  if (!isAllowed || !saysEnough) throw new EventError();
}

/**
 * The payload of a stored event. What another version of the app may have had besides is left out.
 * Undefined when it is damaged.
 */
export function readPayload(kind: EventKind, stored: unknown): EventPayload | undefined {
  if (!isObject(stored)) return undefined;
  const lists = namesFor(kind).flatMap((name) =>
    Object.hasOwn(stored, name) ? [[name, stored[name]] as const] : [],
  );
  if (!lists.every(([, list]) => isList(list))) return undefined;
  if (kind === 'work_on_hold') return stored['over'] === true ? { over: true } : {};
  const requests: EventPayload = Object.fromEntries(lists);
  return kind === 'job_failed' && Object.hasOwn(stored, 'reason')
    ? {
        ...requests,
        reason: asJobFailure(stored['reason']),
        ...(stored['byItself'] === true ? { byItself: true } : {}),
      }
    : requests;
}

/**
 * Both in one, each request once in its list. The result is the same in any order and however often it is
 * done, up to the order of the requests. A job has one reason, so the first one stays. `hasMore` when the
 * second one has something that the first lacks.
 */
export function joinPayloads(
  kind: EventKind,
  first: EventPayload,
  second: EventPayload,
): { readonly payload: EventPayload; readonly hasMore: boolean } {
  // Nothing is ever added to this one: it is over, or it is not.
  if (kind === 'work_on_hold') return { payload: first, hasMore: false };
  const { reason, byItself, over: _, ...before } = first;
  const { reason: later, byItself: laterToo, over: __, ...added } = second;
  const [lists, more]: Readonly<Record<string, readonly RequestRef[]>>[] = [before, added];
  const payload: Record<string, readonly RequestRef[]> = {};
  let hasMore = reason === undefined && later !== undefined;
  for (const name of namesFor(kind)) {
    const all = new Set(lists?.[name]);
    const known = all.size;
    for (const ref of more?.[name] ?? []) all.add(ref);
    if (all.size > known) hasMore = true;
    if (all.size > 0) payload[name] = [...all];
  }
  const kept = reason ?? later;
  if (kept === undefined) return { payload, hasMore };
  // It is about the same job both times.
  const isByItself = byItself ?? laterToo;
  return {
    payload: {
      ...payload,
      reason: kept,
      ...(isByItself === undefined ? {} : { byItself: isByItself }),
    },
    hasMore,
  };
}

/** Every request in it once. */
export function requestsIn(payload: EventPayload): readonly RequestRef[] {
  const lists: readonly unknown[] = Object.values(payload);
  return [...new Set(lists.filter(isList).flat())];
}
