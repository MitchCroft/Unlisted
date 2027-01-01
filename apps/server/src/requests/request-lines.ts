import {
  DAYS_AFTER_REMINDER,
  REPLY_TO_READ,
  statusOf,
  waitsToBeRead,
  type AnswerOf,
  type Bucket,
  type ShownSummary,
  type RequestLine,
  type RequestSummary,
  type ROUTES,
  type StatusContext,
  type StatusView,
  type WaitingNote,
  type WhatToDo,
} from '@unlisted/core';

type Sort = 'urgent' | 'company' | 'newest' | 'oldest';
interface Filter {
  readonly bucket?: Bucket | 'unknown';
  readonly search?: string;
}
/** What a page can ask for. Left out, it gets all of them, the most urgent first. */
export interface Wanted extends Filter {
  readonly sort?: Sort;
}
type Next = RequestLine['next'];

/** What the line of a request is made of, all of the same person. */
export interface LineFacts {
  readonly requests: readonly RequestSummary[];
  /** In the order in which they go. */
  readonly waiting: readonly WaitingNote[];
  readonly replies: readonly ShownSummary[];
}

/** Each request with what it asks somebody to do now, in the order in which they are given. */
export function linesOf(
  { requests, waiting, replies }: LineFacts,
  context: StatusContext,
): RequestLine[] {
  const waitingFor = byRef(waiting);
  const repliesTo = byRef(replies);
  return requests.map((request) =>
    lineOf(request, waitingFor.get(request.ref) ?? [], repliesTo.get(request.ref) ?? [], context),
  );
}

function byRef<Item extends { readonly ref: string }>(
  items: readonly Item[],
): ReadonlyMap<string, readonly Item[]> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(item.ref);
    if (group === undefined) groups.set(item.ref, [item]);
    else group.push(item);
  }
  return groups;
}

export function lineOf(
  request: RequestSummary,
  waiting: readonly WaitingNote[],
  replies: readonly ShownSummary[],
  context: StatusContext,
): RequestLine {
  const facts = statusOf(request, context);
  const mustRead = replies.some(waitsToBeRead);
  const { ref, brokerName: company, via, sentAt, reminder, remindedAt } = request;
  const answered = replies.map(({ receivedAt }) => receivedAt.getTime());
  const hasReminded = reminder === 'sent' || reminder === 'no_further';
  return {
    ref,
    company,
    // Reading takes a minute, and what waits to be sent may not fit any more after it. So it comes first.
    status: mustRead ? TO_READ : facts,
    toDo: mustRead ? 'read-reply' : toDoOf(request, facts, waiting),
    via,
    sentAt: sentAt?.toISOString(),
    answeredAt: answered.length === 0 ? undefined : new Date(Math.max(...answered)).toISOString(),
    remindedAt: hasReminded ? remindedAt?.toISOString() : undefined,
    next: mustRead ? undefined : nextOf(request, facts, context),
  };
}

const TO_READ: StatusView = { kind: 'mapped', bucket: 'needs_you', label: REPLY_TO_READ };

function toDoOf(
  { state, via }: RequestSummary,
  status: StatusView,
  [letter]: readonly WaitingNote[],
): WhatToDo | undefined {
  if (status.kind === 'unmapped') return 'look';
  const { bucket } = status;
  if (bucket !== 'needs_you' && bucket !== 'needs_escalation') return undefined;
  if (letter !== undefined) {
    if (letter.byHandOnly) return 'send-by-hand';
    return letter.followUp === 'answer-wants_details' ? 'details' : 'check-letter';
  }
  if (state === 'id_wall') return 'identity';
  if (bucket === 'needs_escalation') return 'complain';
  // No answer went, or nobody can tell. What the company wants is in its reply.
  if (state === 'answered') return 'read-reply';
  return via === 'form' || state === 'form' || state === 'form_blocked'
    ? 'fill-in-form'
    : 'check-letter';
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** Only for a request that waits for the company: all others wait for the person, or for nobody. */
function nextOf(
  { law, dueAt, reminder, remindedAt }: RequestSummary,
  status: StatusView,
  { regulatorOf }: StatusContext,
): Next {
  if (status.kind !== 'mapped' || status.bucket !== 'waiting_on_broker') return undefined;
  if (reminder === 'not_written') {
    return dueAt && { what: 'reminder', at: dueAt.toISOString() };
  }
  // Without somebody to complain to, nothing comes after the reminder.
  if (reminder !== 'sent' || law === undefined || regulatorOf(law) === null) return undefined;
  if (remindedAt === undefined) return undefined;
  const at = new Date(remindedAt.getTime() + DAYS_AFTER_REMINDER * DAY_IN_MS);
  return { what: 'complain', at: at.toISOString() };
}

export const bucketOf = ({ status }: Pick<RequestLine, 'status'>): Bucket | 'unknown' =>
  status.kind === 'mapped' ? status.bucket : 'unknown';

/**
 * The most urgent first: letters that somebody has written already, then what only a person can do, and at
 * the end what can be done but does not have to.
 */
const URGENCY: Readonly<Record<WhatToDo, number>> = {
  'check-letter': 0,
  details: 1,
  'read-reply': 2,
  'fill-in-form': 3,
  'send-by-hand': 4,
  look: 5,
  identity: 6,
  complain: 7,
};
const urgencyOf = ({ toDo }: RequestLine): number => (toDo === undefined ? 8 : URGENCY[toDo]);

/** Of its own, because the language of the system may not be that of the app. */
const NAMES = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const byName = (a: RequestLine, b: RequestLine): number =>
  NAMES.compare(a.company, b.company) || compare(a.ref, b.ref);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** What never went is at the end, whichever way it is sorted. */
const bySent =
  (direction: 1 | -1) =>
  (a: RequestLine, b: RequestLine): number => {
    if (a.sentAt === undefined || b.sentAt === undefined) {
      return Number(a.sentAt === undefined) - Number(b.sentAt === undefined);
    }
    return direction * compare(a.sentAt, b.sentAt);
  };

const ORDERS: Readonly<Record<Sort, (a: RequestLine, b: RequestLine) => number>> = {
  urgent: (a, b) => urgencyOf(a) - urgencyOf(b),
  company: byName,
  newest: bySent(-1),
  oldest: bySent(1),
};

/** Those that are equal are in the order of the names of the companies. */
export const sorted = (lines: readonly RequestLine[], sort: Sort = 'urgent'): RequestLine[] =>
  lines.toSorted((a, b) => ORDERS[sort](a, b) || byName(a, b));

export function filtered(
  lines: readonly RequestLine[],
  { bucket, search = '' }: Filter,
): RequestLine[] {
  const part = search.trim().toLowerCase();
  return lines.filter(
    (line) =>
      (bucket === undefined || bucketOf(line) === bucket) &&
      line.company.toLowerCase().includes(part),
  );
}

type Summary = Pick<AnswerOf<typeof ROUTES.overview>, 'counts' | 'unknown' | 'toDo' | 'next'>;

export function summaryOf(lines: readonly RequestLine[]): Summary {
  const count = (bucket: Bucket | 'unknown'): number =>
    lines.filter((line) => bucketOf(line) === bucket).length;
  return {
    counts: {
      needs_you: count('needs_you'),
      waiting_on_broker: count('waiting_on_broker'),
      they_say_resolved: count('they_say_resolved'),
      needs_escalation: count('needs_escalation'),
      closed: count('closed'),
    },
    unknown: count('unknown'),
    toDo: sorted(lines.filter(({ toDo }) => toDo !== undefined)),
    next: lines
      .filter(({ next }) => next !== undefined)
      .sort((a, b) => compare(a.next?.at ?? '', b.next?.at ?? '') || byName(a, b)),
  };
}
