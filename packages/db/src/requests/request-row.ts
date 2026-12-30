import { UnreadableRequestError, asRequestRef } from '@unlisted/core';
import type {
  AnswerProgress,
  Damage,
  KeptLetter,
  KnownRequest,
  PersonId,
  ReminderProgress,
  RequestList,
  RequestSummary,
  RequestWithLetters,
  StoredRequests,
  UpstreamRequest,
  WaitingLetter,
} from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type RequestRow = typeof schema.requestView.$inferSelect;
type LetterRow = typeof schema.letter.$inferSelect;

/** What a list does not read. */
type Details = 'log' | 'theirRef' | 'bouncedTo' | 'formText';
export type SummaryRow = Omit<RequestRow, Details | 'personId' | 'nextAction'>;
export type DetailRow = SummaryRow & Pick<RequestRow, Details>;
export type StoredLetterRow = Omit<LetterRow, 'personId' | 'number'>;

/** The row of `read_model`, or what stands in for one that is not there or is damaged. */
export interface ModelRow {
  /** As a text that is another one for each value, whatever the value is. */
  readonly version: string;
  readonly readAt: Date | null;
  readonly fingerprint: string | null;
  readonly damage?: Damage;
}
export const NO_MODEL: ModelRow = { version: '', readAt: null, fingerprint: null };

/** What came of reading one row. One that is damaged does not keep the others from being read. */
export type Read<Item> = { readonly item: Item } | { readonly damage: Damage };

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

function read<Row extends { readonly requestRef: string }, Item>(
  row: Row,
  toItem: (row: Row) => Item,
): Read<Item> {
  try {
    return { item: toItem(row) };
  } catch (error) {
    if (!(error instanceof DamagedValue)) throw error;
    return { damage: { ref: asRequestRef(row.requestRef), place: error.place } };
  }
}

export const readSummary = (row: SummaryRow): Read<RequestSummary> => read(row, toSummary);
export const readRequest = (row: DetailRow): Read<KnownRequest> => read(row, toRequest);
export const readWaiting = (row: StoredLetterRow): Read<WaitingLetter> => read(row, toWaiting);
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
  none: true,
  no_further: true,
  unknown: true,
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

function toSummary(row: SummaryRow): RequestSummary {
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
      sentAt: row.sentAt,
      dueAt: row.dueAt,
      reminderAfterDays: row.reminderAfterDays,
      remindedAt: row.remindedAt,
      noticeDueAt: row.noticeDueAt,
      lastEvent: row.lastEvent,
    }),
  };
}

function toRequest(row: DetailRow): KnownRequest {
  const { log, theirRef, bouncedTo, formText } = row;
  // Both databases take any JSON here.
  if (!isListOfTexts(log)) throw new DamagedValue('request_view.log');
  return { ...toSummary(row), log, ...present({ theirRef, bouncedTo, formText }) };
}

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
  ...present({ to: row.recipient, subject: row.subject, sentAt: row.sentAt }),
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

export const toList = (
  model: ModelRow,
  requests: readonly Read<RequestSummary>[],
): RequestList => ({
  readAt: model.readAt ?? undefined,
  requests: itemsOf(requests),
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
): StoredRequests => ({
  version: model.version,
  readAt: model.readAt ?? undefined,
  fingerprint: model.fingerprint ?? undefined,
  requests: itemsOf(requests),
  waiting: itemsOf(waiting),
  sent: itemsOf(sent),
  damaged: {
    // The next save writes that row again too.
    requests: [...damageOf(model), ...damageIn(requests)],
    waiting: damageIn(waiting),
    sent: damageIn(sent),
  },
});

const damageOf = ({ damage }: ModelRow): Damage[] => (damage === undefined ? [] : [damage]);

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
  theirRef: request.theirRef ?? null,
  bouncedTo: request.bouncedTo ?? null,
  formText: request.formText ?? null,
  log: request.log,
});

/** The rows of these letters, numbered from the one after `last`. */
export const letterRows = (
  personId: PersonId,
  status: LetterRow['status'],
  letters: readonly (WaitingLetter | KeptLetter)[],
  last = 0,
): LetterRow[] =>
  letters.map((letter, index) => ({
    personId,
    status,
    number: last + index + 1,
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
 * Letters are numbered after the highest number below this one, so a damaged one does not decide it.
 * SQLite sorts text and bytes above every number, so they are not below it either.
 */
export const TOO_HIGH = 2_000_000_000;

/** So many rows go into one statement. Both databases limit how many values one can have. */
export function inPortions<Item>(items: readonly Item[]): Item[][] {
  const SIZE = 500;
  return Array.from({ length: Math.ceil(items.length / SIZE) }, (_, index) =>
    items.slice(index * SIZE, (index + 1) * SIZE),
  );
}
