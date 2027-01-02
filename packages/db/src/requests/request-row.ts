import { createHash } from 'node:crypto';
import { UnreadableRequestError, asJobId, asRequestRef } from '@unlisted/core';
import type {
  AnswerProgress,
  Damage,
  DamagedRequest,
  DetailPart,
  KeptLetter,
  KnownRequest,
  KnownDetails,
  LetterNotSent,
  PersonId,
  RecordMark,
  ReminderProgress,
  RequestList,
  RequestRef,
  RequestSummary,
  RequestWithLetters,
  StoredMark,
  StoredRequests,
  UpstreamRequest,
  WaitingLetter,
  WaitingNote,
} from '@unlisted/core';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Column, SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';
import type { StoredDetails, StoredNotSent } from '../schema/types.js';

/** The same in both databases; a test keeps their schemas in step. */
type RequestRow = typeof schema.requestView.$inferSelect;
type LetterRow = typeof schema.letter.$inferSelect;

/** Letters that were kept without anybody knowing when they went (`RequestRepository.isAnyWithoutTime`). */
export const withoutTime = (
  letter: Readonly<Record<'personId' | 'status' | 'recipient' | 'sentAt', Column>>,
  personId: PersonId,
): SQL | undefined =>
  and(
    eq(letter.personId, personId),
    eq(letter.status, 'sent'),
    isNotNull(letter.recipient),
    isNull(letter.sentAt),
  );

/** What a list does not read. */
type Details =
  'log' | 'lastLetterId' | 'theirRef' | 'bouncedTo' | 'formText' | 'notSent' | 'checksum';
export type SummaryRow = Omit<RequestRow, Details | 'personId' | 'nextAction'>;
export type DetailRow = SummaryRow & Pick<RequestRow, Details>;
export type StoredLetterRow = Omit<LetterRow, 'personId' | 'number'>;

export type NoteRow = Pick<LetterRow, 'requestRef' | 'followUp' | 'kind' | 'byHandOnly' | 'sentAt'>;

/** The row of `read_model`, or what stands in for one that is not there or is damaged. */
export interface ModelRow {
  /** As a text that is another one for each value, whatever the value is. */
  readonly version: string;
  /** Empty when there is none that an approval can stand for. */
  readonly lettersVersion: string;
  readonly readAt: Date | null;
  readonly readFrom?: string;
  readonly mark: StoredMark;
  readonly damage?: Damage;
}
/** No person ever has so many changes. A number above it is damaged, and Postgres takes no larger one. */
export const HIGHEST_VERSION = 2_000_000_000;
export const NO_MODEL: ModelRow = {
  version: '',
  lettersVersion: '',
  readAt: null,
  mark: { kind: 'none' },
};

/**
 * What `read_model.fingerprint` holds for a mark: nothing, `left:<fingerprint>`, `job:<job id>` or
 * `job:<job id>:<fingerprint>`.
 */
export function markText(mark: RecordMark): string | null {
  if (mark.kind === 'none') return null;
  if (mark.kind === 'left') return `left:${mark.fingerprint}`;
  return ['job', mark.jobId, ...(mark.before === undefined ? [] : [mark.before])].join(':');
}

/** Whatever is stored there. SQLite takes bytes as well. */
export function toMark(stored: unknown): StoredMark {
  if (stored === null) return { kind: 'none' };
  const [, left, jobId, before] =
    (typeof stored === 'string' ? /^(?:left:(.+)|job:([^:]+)(?::(.+))?)$/s.exec(stored) : null) ??
    [];
  if (left !== undefined) return { kind: 'left', fingerprint: left };
  if (jobId === undefined) return { kind: 'damaged' };
  return { kind: 'job', jobId: asJobId(jobId), ...(before === undefined ? {} : { before }) };
}

export const isSameMark = (one: StoredMark, other: StoredMark): boolean =>
  one.kind === 'damaged' || other.kind === 'damaged'
    ? one.kind === other.kind
    : markText(one) === markText(other);

/** What came of reading one row. One that is damaged does not keep the others from being read. */
export type Read<Item> =
  | { readonly item: Item }
  /** `went` is whether the row has a time at which something went. */
  | { readonly damage: Damage; readonly went: boolean; readonly saved?: SavedValues };
type SavedValues = NonNullable<DamagedRequest['saved']>;

const itemsOf = <Item>(rows: readonly Read<Item>[]): Item[] =>
  rows.flatMap((row) => ('item' in row ? [row.item] : []));
const damageIn = (rows: readonly Read<unknown>[]): Damage[] =>
  rows.flatMap((row) => ('damage' in row ? [row.damage] : []));

/** Thrown for a value that the app cannot have written. It never leaves this file. */
class DamagedValue extends Error {
  constructor(readonly place: string) {
    super('damaged value');
  }
}

function read<Row extends { readonly requestRef: string; readonly sentAt: Date | null }, Item>(
  row: Row,
  toItem: (row: Row) => Item,
): Read<Item> {
  try {
    return { item: toItem(row) };
  } catch (error) {
    if (!(error instanceof DamagedValue)) throw error;
    const { requestRef, sentAt } = row;
    return {
      damage: { ref: asRequestRef(requestRef), place: error.place },
      went: sentAt !== null,
    };
  }
}

export const readSummary = (row: SummaryRow): Read<RequestSummary> => read(row, toSummary);
export const readRequest = (row: DetailRow): Read<KnownRequest> => read(row, toRequest);
/** For a rebuild, which decides by three of the values. They have to be the ones that were saved. */
export function readSaved(row: DetailRow): Read<KnownRequest> {
  const saved = savedIn(row);
  const request = read(row, toRequest);
  if ('damage' in request) return { ...request, ...(saved === undefined ? {} : { saved }) };
  if (saved !== undefined) return request;
  const damage = { ref: request.item.ref, place: 'request_view.checksum' };
  return { damage, went: row.sentAt !== null };
}
/** Undefined when the time or the history is not what was saved, or the reference is not. */
export function savedIn(row: ComparedRow): SavedValues | undefined {
  const { sentAt, log } = row;
  if (isNoTime(sentAt) || row.checksum !== checksumOf(row)) return undefined;
  return { log, ...present({ sentAt }) };
}
type ComparedRow = Pick<DetailRow, 'requestRef' | 'sentAt' | 'log' | 'checksum'>;
export const readWaiting = (row: StoredLetterRow): Read<WaitingLetter> => read(row, toWaiting);
export const readNote = (row: NoteRow): Read<WaitingNote> =>
  read(row, ({ requestRef, followUp, kind, byHandOnly }) => ({
    ref: asRequestRef(requestRef),
    ...present({ followUp }),
    kind: oneOf(KINDS, kind, 'letter.kind'),
    byHandOnly,
  }));
export const readKept = (row: StoredLetterRow): Read<KeptLetter> => read(row, toKept);

const VIA: Readonly<Record<UpstreamRequest['via'], true>> = {
  email: true,
  form: true,
  unknown: true,
};
const ANSWERS: Readonly<Record<AnswerProgress, true>> = {
  queued: true,
  sent: true,
  set_aside: true,
  not_sent: true,
  unknown: true,
};
const REMINDERS: Readonly<Record<ReminderProgress, true>> = {
  not_written: true,
  queued: true,
  sent: true,
  never_went: true,
  none: true,
  no_further: true,
  unknown: true,
};
const NO_LONGER_HANDLED: Readonly<Record<NonNullable<UpstreamRequest['noLongerHandled']>, true>> = {
  'left-out': true,
  'off-the-list': true,
};
const KINDS: Readonly<Record<WaitingLetter['kind'], true>> = {
  'first-letter': true,
  answer: true,
  reminder: true,
  'final-notice': true,
  other: true,
};

/** Both databases take any text here. */
function oneOf<Value extends string>(
  values: Readonly<Record<Value, true>>,
  value: Value,
  place: string,
): Value {
  if (!Object.hasOwn(values, value)) throw new DamagedValue(place);
  return value;
}

/** Postgres has a time that never comes, and one before all others. */
const isNoTime = (value: Date | null): boolean => value !== null && Number.isNaN(value.getTime());

function time(value: Date | null, place: string): Date | null {
  if (isNoTime(value)) throw new DamagedValue(place);
  return value;
}

function toSummary(row: SummaryRow): RequestSummary {
  const { noLongerHandled: why } = row;
  return {
    ref: asRequestRef(row.requestRef),
    brokerKey: row.brokerKey,
    brokerName: row.brokerName,
    ownPhoneCompany: row.ownPhoneCompany,
    state: row.state,
    via: oneOf(VIA, row.via, 'request_view.via'),
    answer: oneOf(ANSWERS, row.answer, 'request_view.answer'),
    reminder: oneOf(REMINDERS, row.reminder, 'request_view.reminder'),
    sendRefused: row.sendRefused,
    byHandOnly: row.byHandOnly,
    ...present({
      law: row.law,
      sentAt: time(row.sentAt, 'request_view.sent_at'),
      dueAt: time(row.dueAt, 'request_view.due_at'),
      reminderAfterDays: row.reminderAfterDays,
      remindedAt: time(row.remindedAt, 'request_view.reminded_at'),
      noticeDueAt: time(row.noticeDueAt, 'request_view.notice_due_at'),
      lastEvent: row.lastEvent,
      details: toDetails(row.details),
      noLongerHandled: why && oneOf(NO_LONGER_HANDLED, why, 'request_view.no_longer_handled'),
    }),
  };
}

function toRequest(row: DetailRow): KnownRequest {
  const { log, lastLetterId, theirRef, bouncedTo, formText, notSent } = row;
  // Both databases take any JSON here.
  if (!isListOfTexts(log)) throw new DamagedValue('request_view.log');
  return {
    ...toSummary(row),
    log,
    ...present({ lastLetterId, theirRef, bouncedTo, formText, notSent: toNotSent(notSent) }),
  };
}

/** Damage says as much as nothing: of a text without them, the app says that it cannot tell. */
function toDetails(stored: StoredDetails | null): KnownDetails | null {
  if (!isStoredDetails(stored)) return null;
  const { setAside, ...rest } = stored;
  const at = new Date(setAside?.at ?? Number.NaN);
  return {
    ...rest,
    ...(setAside === undefined || isNoTime(at) ? {} : { setAside: { ...setAside, at } }),
  };
}

const isStoredDetails = (stored: unknown): stored is StoredDetails =>
  isObject(stored) &&
  isPrints(stored['now'], DETAIL_PARTS) &&
  Array.isArray(stored['texts']) &&
  stored['texts'].every(
    (text) =>
      isObject(text) &&
      typeof text['what'] === 'string' &&
      typeof text['text'] === 'string' &&
      (text['with'] === undefined || isPrints(text['with'])),
  ) &&
  (stored['subject'] === undefined ||
    (isObject(stored['subject']) &&
      typeof stored['subject']['text'] === 'string' &&
      (stored['subject']['with'] === undefined || isPrints(stored['subject']['with'])))) &&
  (stored['setAside'] === undefined ||
    (isObject(stored['setAside']) &&
      Number.isInteger(stored['setAside']['line']) &&
      ['answer', 'reminder', 'final-notice'].includes(String(stored['setAside']['what']))));
const DETAIL_PARTS: readonly DetailPart[] = ['name', 'addresses', 'where', 'place', 'law'];
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** With all of `parts`: compared with one that is missing, every text would seem old. */
const isPrints = (value: unknown, parts: readonly DetailPart[] = []): boolean =>
  isObject(value) &&
  parts.every((part) => Object.hasOwn(value, part)) &&
  Object.values(value).every((print) => typeof print === 'string');

const toStoredDetails = (details: KnownDetails | undefined): StoredDetails | null => {
  if (details === undefined) return null;
  const { setAside, ...rest } = details;
  return { ...rest, ...(setAside && { setAside: { ...setAside, at: setAside.at.toISOString() } }) };
};

function toNotSent(stored: StoredNotSent | null): LetterNotSent | null {
  if (stored === null) return null;
  const isWhole =
    typeof stored === 'object' &&
    Number.isInteger(stored.line) &&
    typeof stored.at === 'string' &&
    !Number.isNaN(Date.parse(stored.at)) &&
    (stored.letter === undefined || isLetterToCopy(stored.letter));
  if (!isWhole) throw new DamagedValue('request_view.not_sent');
  const { at, letter, line } = stored;
  return {
    ...{ line, at: new Date(at) },
    ...(letter && { letter: { to: letter.to, subject: letter.subject, text: letter.text } }),
  };
}

const isLetterToCopy = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  ['to', 'subject', 'text'].every(
    (name) => typeof (value as Readonly<Record<string, unknown>>)[name] === 'string',
  );

/**
 * **Changing what comes out of this lets older copies through.** Every row that is there would have
 * another checksum, and would count as damaged once. Of such a row only the reference is compared, so an
 * older copy with the same references would take its place. Whoever changes the form has to accept the
 * old one too, until each row was written again.
 */
const checksumOf = ({ requestRef, sentAt, log }: Omit<ComparedRow, 'checksum'>): string =>
  createHash('sha256')
    .update(JSON.stringify([requestRef, sentAt, log]))
    .digest('base64url');

const isListOfTexts = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function toWaiting(row: StoredLetterRow): WaitingLetter {
  const { recipient, subject } = row;
  // Only a letter that went can lack these.
  if (recipient === null) throw new DamagedValue('letter.recipient');
  if (subject === null) throw new DamagedValue('letter.subject');
  return { ...toLetter(row), to: recipient, subject, byHandOnly: row.byHandOnly };
}

const toKept = (row: StoredLetterRow): KeptLetter => ({
  ...toLetter(row),
  ...present({
    to: row.recipient,
    subject: row.subject,
    sentAt: time(row.sentAt, 'letter.sent_at'),
  }),
});

const toLetter = (
  row: StoredLetterRow,
): Pick<KeptLetter, 'ref' | 'followUp' | 'kind' | 'brokerName' | 'text'> => ({
  ref: asRequestRef(row.requestRef),
  ...present({ followUp: row.followUp }),
  kind: oneOf(KINDS, row.kind, 'letter.kind'),
  brokerName: row.brokerName,
  text: row.text,
});

/** The fields that have a value. */
function present<Fields extends object>(
  fields: Fields,
): { [Key in keyof Fields]?: NonNullable<Fields[Key]> } {
  const entries = Object.entries(fields).filter(([, value]) => value !== null);
  return Object.fromEntries(entries) as ReturnType<typeof present<Fields>>;
}

/** Notes beside the requests which of them the removal tool has no checked way for. */
export const markedIn = (list: RequestList, notCovered: ReadonlySet<RequestRef>): RequestList => ({
  ...list,
  requests: list.requests.map((request) => marked(request, notCovered)),
});
export const marked = <Request extends RequestSummary>(
  request: Request,
  notCovered: ReadonlySet<RequestRef>,
): Request => (notCovered.has(request.ref) ? { ...request, notCovered: true } : request);

export const toList = (
  model: ModelRow,
  requests: readonly Read<RequestSummary>[],
  waiting: readonly Read<WaitingNote>[],
): RequestList => ({
  readAt: model.readAt ?? undefined,
  requests: itemsOf(requests),
  waiting: itemsOf(waiting),
  damaged: [...damageOf(model), ...damageIn(requests)],
});

export function toRequestWithLetters(
  personId: PersonId,
  request: Read<KnownRequest>,
  waiting: readonly Read<WaitingLetter>[],
  sent: readonly Read<KeptLetter>[],
): RequestWithLetters {
  if ('damage' in request) throw new UnreadableRequestError(personId, request.damage);
  return {
    request: request.item,
    waiting: itemsOf(waiting),
    sent: sent.map((row) => ('item' in row ? row.item : 'unreadable')),
    damaged: [...damageIn(waiting), ...damageIn(sent)],
  };
}

/** All of them, or an error when one is damaged. */
export function everyWaiting(
  personId: PersonId,
  waiting: readonly Read<WaitingLetter>[],
): readonly WaitingLetter[] {
  const [damage] = damageIn(waiting);
  if (damage !== undefined) throw new UnreadableRequestError(personId, damage);
  return itemsOf(waiting);
}

export const toStored = (
  model: ModelRow,
  requests: readonly Read<KnownRequest>[],
  waiting: readonly Read<WaitingLetter>[],
  sent: readonly Read<KeptLetter>[],
  notCovered: ReadonlySet<RequestRef>,
): StoredRequests => ({
  version: model.version,
  lettersVersion: model.lettersVersion,
  readAt: model.readAt ?? undefined,
  readFrom: model.readFrom,
  mark: model.mark,
  requests: itemsOf(requests),
  waiting: itemsOf(waiting),
  sent: itemsOf(sent),
  ...(notCovered.size === 0 ? {} : { notCovered }),
  damaged: {
    record: damageOf(model),
    requests: requests.flatMap((row) => {
      if (!('damage' in row)) return [];
      const { damage, ...rest } = row;
      return [{ ...damage, ...rest }];
    }),
    waiting: damageIn(waiting),
    sent: damageIn(sent),
  },
});

const damageOf = ({ damage }: ModelRow): Damage[] => (damage === undefined ? [] : [damage]);

/** The row of `read_model` when both databases could read it. */
export const toModel = (
  { version, lettersVersion }: Pick<ModelRow, 'version' | 'lettersVersion'>,
  readAt: Date | null,
  mark: unknown,
  readFrom: unknown,
): ModelRow => ({
  version,
  lettersVersion,
  mark: toMark(mark),
  // A damaged one is no fingerprint, so the list is read again.
  ...(typeof readFrom === 'string' ? { readFrom } : {}),
  ...(isNoTime(readAt)
    ? { readAt: null, damage: { ref: undefined, place: 'read_model.read_at' } }
    : { readAt }),
});

/** Every column, so that nothing stays of what was there before. */
export const requestRow = (
  personId: PersonId,
  request: KnownRequest,
): DetailRow & { personId: PersonId } => ({
  personId,
  requestRef: request.ref,
  brokerKey: request.brokerKey,
  brokerName: request.brokerName,
  ownPhoneCompany: request.ownPhoneCompany,
  state: request.state,
  via: request.via,
  law: request.law ?? null,
  sentAt: request.sentAt ?? null,
  dueAt: request.dueAt ?? null,
  reminderAfterDays: request.reminderAfterDays ?? null,
  answer: request.answer,
  reminder: request.reminder,
  remindedAt: request.remindedAt ?? null,
  noticeDueAt: request.noticeDueAt ?? null,
  sendRefused: request.sendRefused,
  byHandOnly: request.byHandOnly,
  lastEvent: request.lastEvent ?? null,
  details: toStoredDetails(request.details),
  noLongerHandled: request.noLongerHandled ?? null,
  theirRef: request.theirRef ?? null,
  bouncedTo: request.bouncedTo ?? null,
  formText: request.formText ?? null,
  log: request.log,
  lastLetterId: request.lastLetterId ?? null,
  notSent: request.notSent ? { ...request.notSent, at: request.notSent.at.toISOString() } : null,
  checksum: checksumOf({
    requestRef: request.ref,
    sentAt: request.sentAt ?? null,
    log: request.log,
  }),
});

/** The rows of these letters, in this order. Left out, `numbers` are 1, 2 and so on. */
export const letterRows = (
  personId: PersonId,
  status: LetterRow['status'],
  letters: readonly (WaitingLetter | KeptLetter)[],
  numbers?: readonly number[],
): LetterRow[] =>
  letters.map((letter, index) => ({
    personId,
    status,
    number: numbers?.[index] ?? index + 1,
    requestRef: letter.ref,
    followUp: letter.followUp ?? null,
    kind: letter.kind,
    brokerName: letter.brokerName,
    recipient: letter.to ?? null,
    subject: letter.subject ?? null,
    sentAt: 'sentAt' in letter ? letter.sentAt : null,
    byHandOnly: 'byHandOnly' in letter && letter.byHandOnly,
    text: letter.text,
  }));

/**
 * Numbers for that many more letters that went, after those of the ones that are there. None of them
 * ever goes, so the next number is one more than how many there are. A damaged number can be anything,
 * so one that is taken is left out.
 */
export function numbersAfter(taken: readonly unknown[], howMany: number): number[] {
  const isTaken = new Set(taken);
  const numbers: number[] = [];
  for (let number = taken.length + 1; numbers.length < howMany; number += 1) {
    if (!isTaken.has(number)) numbers.push(number);
  }
  return numbers;
}

/** So many rows go into one statement. Both databases limit how many values one can have. */
export function inPortions<Item>(items: readonly Item[]): Item[][] {
  const SIZE = 500;
  return Array.from({ length: Math.ceil(items.length / SIZE) }, (_, index) =>
    items.slice(index * SIZE, (index + 1) * SIZE),
  );
}
