import {
  DAYS_AFTER_REMINDER,
  REPLY_DAMAGED,
  REPLY_TO_READ,
  isRequestOpen,
  keptBackFor,
  oldDetailsOf,
  statusOf,
  textOfLetter,
  waitsToBeRead,
  whyNoLongerHandled,
  whyNothingToDo,
  type AnswerOf,
  type Bucket,
  type ReplyDamage,
  type RequestRef,
  type ShownSummary,
  type RequestLine,
  type RequestSummary,
  type ROUTES,
  type StatusContext,
  type StatusView,
  type WaitingNote,
  type WhatToDo,
} from '@unlisted/core';
import type { WhoSaid } from '../audit/shown-accounts.js';
import { saidAnswer } from './timeline.js';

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
  readonly damagedReplies: readonly ReplyDamage[];
  /** The complaints that somebody has put away (`complaintOf`). */
  readonly putAway: PutAway;
  readonly isBehind: boolean;
}
type PutAway = ReadonlyMap<RequestRef, string>;
export interface LineContext extends StatusContext {
  readonly who: WhoSaid;
}

/** Each request with what it asks somebody to do now, in the order in which they are given. */
export function linesOf(
  { requests, waiting, replies, damagedReplies, putAway, isBehind }: LineFacts,
  context: LineContext,
): RequestLine[] {
  const waitingFor = byRef(waiting);
  const repliesTo = byRef(replies);
  const damagedTo = byRef(damagedReplies);
  return requests.map((request) =>
    lineOf(
      request,
      waitingFor.get(request.ref) ?? [],
      repliesTo.get(request.ref) ?? [],
      context,
      damagedTo.get(request.ref),
      putAway,
      isBehind,
    ),
  );
}

function byRef<Item extends { readonly ref: string | undefined }>(
  items: readonly Item[],
): ReadonlyMap<string, readonly Item[]> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    if (item.ref === undefined) continue;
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
  context: LineContext,
  damagedReplies: readonly Pick<ReplyDamage, 'id' | 'isRead'>[] = [],
  putAway: PutAway = new Map(),
  /** The removal tool does not have the details of now, or nobody knows whether it has. */
  isBehind = false,
): RequestLine {
  const facts = statusOf(request, context);
  const first = replyFirst(facts, replies, damagedReplies);
  const { ref, brokerName: company, via, sentAt, reminder, remindedAt } = request;
  const counted = context.counted.get(ref);
  const answered = replies.map(({ receivedAt }) => receivedAt.getTime());
  const hasReminded = reminder === 'sent' || reminder === 'no_further';
  // Nobody has to check a letter that does not go.
  const toCheck = request.notCovered === true ? [] : waiting;
  const toDo = first?.toDo ?? toDoOf(request, facts, toCheck);
  const before = toDo === 'complain' ? putAway.get(ref) : undefined;
  const isPutAway =
    before !== undefined && !hasNews(before, complaintOf(request, replies, damagedReplies));
  return {
    ref,
    company,
    // Reading takes a minute, and what waits to be sent may not fit any more after it. So it comes first.
    status: first?.status ?? facts,
    toDo: isPutAway ? undefined : toDo,
    ...(isPutAway ? { complaintPutAway: true } : {}),
    via,
    sentAt: sentAt?.toISOString(),
    answeredAt: answered.length === 0 ? undefined : new Date(Math.max(...answered)).toISOString(),
    remindedAt: hasReminded ? remindedAt?.toISOString() : undefined,
    next: first === undefined ? nextOf(request, facts, context) : undefined,
    // What does not go needs no word about the details in it.
    ...(isGivenUp(request) ? {} : oldDetailsIn(request, waiting, isBehind)),
    ...setAsideByMove(request, facts),
    ...saidOf(request, context),
    ...(counted?.isFirst === true && sentAt !== undefined ? { countedAsSent: true } : {}),
    ...(counted?.isReminder === true ? { reminderCountedAsSent: true } : {}),
  };
}

/** Nobody has to do anything about it, although the company settled nothing. */
const isGivenUp = (request: RequestSummary): boolean =>
  whyNothingToDo(request, whyNoLongerHandled(request)) !== undefined;

/** What the company has settled since is no matter of what somebody said any more. */
function saidOf(
  request: RequestSummary,
  { keptBack, who }: LineContext,
): Pick<RequestLine, 'said'> {
  const last = keptBack.answers?.get(request.ref);
  return last?.said === undefined || !isRequestOpen(request)
    ? {}
    : { said: { ...saidAnswer(last.said, who), replyId: last.id } };
}

function oldDetailsIn(
  request: RequestSummary,
  waiting: readonly WaitingNote[],
  isBehind: boolean,
): Pick<RequestLine, 'oldDetails'> {
  const { state, via } = request;
  const isForm = via === 'form' && (state === 'draft' || state === 'form');
  const names = [...waiting.map(textOfLetter), ...(isForm ? [{ what: 'form' as const }] : [])];
  const old = names.flatMap((name) => oldDetailsOf(request, name, isBehind) ?? []);
  return old.length === 0
    ? {}
    : {
        oldDetails: {
          isCertain: old.some(({ isCertain }) => isCertain),
          ...(isBehind ? { isBehind } : {}),
        },
      };
}

/** Nothing of it matters any more once the company says that it is settled. */
function setAsideByMove(
  { details }: RequestSummary,
  status: StatusView,
): Pick<RequestLine, 'setAsideByMove'> {
  const aside = details?.setAside;
  const isSettled = status.kind === 'mapped' && status.bucket === 'they_say_resolved';
  return aside === undefined || isSettled
    ? {}
    : { setAsideByMove: { kind: aside.what, at: aside.at.toISOString() } };
}

/** What is known about a complaint, as it is kept when somebody puts it away. */
type Complaint = readonly [standing: string, replies: number, ids: readonly string[]];

/**
 * What a complaint about this request is about: where it stands, and the replies that are there, by their ids.
 * The dates of those say nothing: the sender writes them, and a text that comes later brings another one.
 */
export function complaintOf(
  { state, sentAt, remindedAt, noticeDueAt }: RequestSummary,
  replies: readonly Pick<ShownSummary, 'id'>[],
  damaged: readonly Pick<ReplyDamage, 'id'>[],
): string {
  const all = [...replies, ...damaged];
  const complaint: Complaint = [
    JSON.stringify([state, sentAt, remindedAt, noticeDueAt]),
    all.length,
    all.flatMap(({ id }) => id ?? []),
  ];
  return JSON.stringify(complaint);
}

/**
 * Whether there is something new since it was put away, so that it shows again. That is another standing of the
 * request, or another reply. One that is gone, or that is read or damaged by now, is not new. Of a reply
 * whose id is damaged only the number tells that it came.
 */
function hasNews(putAway: string, now: string): boolean {
  const [before, after] = [readComplaint(putAway), readComplaint(now)];
  if (before === undefined || after === undefined) return true;
  const [standing, replies, ids] = before;
  const known = new Set(ids);
  return after[0] !== standing || after[1] > replies || after[2].some((id) => !known.has(id));
}

/** Undefined when it is damaged. */
function readComplaint(text: string): Complaint | undefined {
  try {
    const said: unknown = JSON.parse(text);
    if (!Array.isArray(said)) return undefined;
    const [standing, replies, ids] = said as readonly unknown[];
    return typeof standing === 'string' && typeof replies === 'number' && isTexts(ids)
      ? [standing, replies, ids]
      : undefined;
  } catch {
    return undefined;
  }
}
const isTexts = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((each) => typeof each === 'string');

type ReplyFirst = Pick<RequestLine, 'status' | 'toDo'>;
const TO_READ: ReplyFirst = {
  status: { kind: 'mapped', bucket: 'needs_you', label: REPLY_TO_READ },
  toDo: 'read-reply',
};
const DAMAGED: ReplyFirst = {
  status: { kind: 'mapped', bucket: 'needs_you', label: REPLY_DAMAGED },
  toDo: 'reply-damaged',
};

/**
 * Whether the request asks nobody for anything. Only then is a damaged reply the thing to do: nobody can
 * repair it, so it would hide for good what else there is.
 */
export const asksNothing = (status: StatusView): boolean =>
  status.kind === 'mapped' && status.bucket !== 'needs_you' && status.bucket !== 'needs_escalation';

/** What a reply asks of somebody in place of what the request says. */
function replyFirst(
  status: StatusView,
  replies: readonly ShownSummary[],
  damaged: readonly Pick<ReplyDamage, 'isRead'>[],
): ReplyFirst | undefined {
  if (replies.some(waitsToBeRead)) return TO_READ;
  return asksNothing(status) && damaged.some(({ isRead }) => isRead !== true) ? DAMAGED : undefined;
}

function toDoOf(
  { state, via }: RequestSummary,
  status: StatusView,
  [letter]: readonly WaitingNote[],
): WhatToDo | undefined {
  if (status.kind === 'unmapped') return 'look';
  if (asksNothing(status)) return undefined;
  if (letter !== undefined) {
    if (letter.byHandOnly) return 'send-by-hand';
    return letter.followUp === 'answer-wants_details' ? 'details' : 'check-letter';
  }
  if (state === 'id_wall') return 'identity';
  if (status.bucket === 'needs_escalation') return 'complain';
  if (state === 'answered') return 'answer-missing';
  return via === 'form' || state === 'form' || state === 'form_blocked'
    ? 'fill-in-form'
    : 'check-letter';
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** Only for a request that waits for the company: all others wait for the person, or for nobody. */
function nextOf(request: RequestSummary, status: StatusView, context: StatusContext): Next {
  const { law, dueAt, reminder, remindedAt } = request;
  if (status.kind !== 'mapped' || status.bucket !== 'waiting_on_broker') return undefined;
  const isKeptBack = keptBackFor(request, context) !== undefined;
  const hasRegulator =
    law !== undefined &&
    context.regulatorOf(law) !== null &&
    // No complaint comes next while nobody knows whether anything went.
    context.counted.get(request.ref)?.isOnly !== true;
  const isToWrite = reminder === 'not_written' && !isKeptBack;
  // Once it is overdue, the days until somebody can complain count already.
  const isOverdue = isToWrite && dueAt !== undefined && context.now > dueAt;
  if (isToWrite && !(isOverdue && hasRegulator)) {
    return dueAt && { what: 'reminder', at: dueAt.toISOString() };
  }
  // Without somebody to complain to, nothing comes after the reminder.
  const isWithout = isKeptBack || isOverdue;
  if (reminder !== 'sent' && reminder !== 'never_went' && !isWithout) return undefined;
  const from = isWithout ? dueAt : remindedAt;
  if (from === undefined || !hasRegulator) return undefined;
  const at = new Date(from.getTime() + DAYS_AFTER_REMINDER * DAY_IN_MS);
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
  'answer-missing': 3,
  'fill-in-form': 4,
  'send-by-hand': 5,
  'reply-damaged': 6,
  look: 7,
  identity: 8,
  complain: 9,
};
const urgencyOf = ({ toDo }: RequestLine): number => (toDo === undefined ? 10 : URGENCY[toDo]);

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

type Summary = Pick<
  AnswerOf<typeof ROUTES.overview>,
  'counts' | 'saidHere' | 'waitingForCounted' | 'unknown' | 'toDo' | 'next'
>;

export function summaryOf(lines: readonly RequestLine[]): Summary {
  const count = (bucket: Bucket | 'unknown'): number =>
    lines.filter((line) => bucketOf(line) === bucket).length;
  // With `details`, the company is asked on, and its bucket does not come from what was said.
  const isSaid = ({ said }: RequestLine): boolean =>
    said !== undefined && said.meaning !== 'details';
  const countSaid = (bucket: Bucket): number =>
    lines.filter((line) => bucketOf(line) === bucket && isSaid(line)).length;
  const waitingForCounted = lines.filter(
    (line) => line.countedAsSent === true && bucketOf(line) === 'waiting_on_broker',
  ).length;
  return {
    saidHere: {
      they_say_resolved: countSaid('they_say_resolved'),
      needs_escalation: countSaid('needs_escalation'),
    },
    counts: {
      needs_you: count('needs_you'),
      waiting_on_broker: count('waiting_on_broker'),
      they_say_resolved: count('they_say_resolved'),
      needs_escalation: count('needs_escalation'),
      closed: count('closed'),
    },
    ...(waitingForCounted === 0 ? {} : { waitingForCounted }),
    unknown: count('unknown'),
    toDo: sorted(lines.filter(({ toDo }) => toDo !== undefined)),
    next: lines
      .filter(({ next }) => next !== undefined)
      .sort((a, b) => compare(a.next?.at ?? '', b.next?.at ?? '') || byName(a, b)),
  };
}
