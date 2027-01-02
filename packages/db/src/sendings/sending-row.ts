import {
  ANSWERS,
  LETTER_STATES,
  UnreadableSendingError,
  asAccountId,
  asJobId,
  asPersonId,
  asRequestRef,
  asSendId,
  inDoubt,
} from '@unlisted/core';
import type {
  AnsweredLetter,
  Approval,
  KeptLetter,
  LetterInDoubt,
  LetterPart,
  LetterState,
  PersonId,
  SendEnded,
  SendingLetter,
  StoredSending,
  Tries,
  WaitingLetter,
} from '@unlisted/core';
import { sql } from 'drizzle-orm';
import type { Column, SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type SendingRow = typeof schema.sending.$inferSelect;
export type LetterRow = typeof schema.sendingLetter.$inferSelect;

/** A state as it is stored, also when it is damaged and no text. */
export const anyState = (state: Column): SQL<LetterState> =>
  sql<LetterState>`cast(${state} as text)`;

/** What was said of a letter, as it is stored. A damaged one does not keep the others from being read. */
export const anyWord = (said: Column): SQL<string> => sql<string>`cast(${said} as text)`;

const SETTLED = Object.keys(LETTER_STATES).filter((state) => inDoubt(state) === undefined);
/** Every other state, a damaged one included. */
export const isInDoubt = (state: Column): SQL => sql`${state} not in ${SETTLED}`;

export const toAnswered = (row: {
  readonly requestRef: string;
  readonly followUp: string | null;
  readonly brokerName: string;
  readonly fingerprint: string;
  readonly said: string;
}): AnsweredLetter => ({
  ref: asRequestRef(row.requestRef),
  ...(row.followUp === null ? {} : { followUp: row.followUp }),
  brokerName: row.brokerName,
  fingerprint: row.fingerprint,
  said: row.said,
});

/** A row of a letter as the rules of the core take it, with what only the database needs. */
export interface LetterOfRow extends SendingLetter {
  readonly number: number;
  /** Undefined when they are not there, as for every letter that is not in doubt. */
  readonly given: Pick<WaitingLetter, 'to' | 'subject' | 'text'> | undefined;
}

/** Does not look at what is in it: whatever is no state counts as in doubt. */
export function toLetterOfRow(row: LetterRow): LetterOfRow {
  const { recipient, subject, text } = row;
  return {
    number: row.number,
    ref: asRequestRef(row.requestRef),
    ...(row.followUp === null ? {} : { followUp: row.followUp }),
    kind: row.kind,
    brokerName: row.brokerName,
    part: row.part,
    fingerprint: row.fingerprint,
    state: row.state,
    ...(row.said === null ? {} : { said: row.said }),
    given:
      recipient === null || subject === null || text === null
        ? undefined
        : { to: recipient, subject, text },
  };
}

const PARTS: Readonly<Record<LetterPart, true>> = {
  send: true,
  'set-aside': true,
  'by-hand': true,
};
const KINDS: Readonly<Record<WaitingLetter['kind'], true>> = {
  'first-letter': true,
  answer: true,
  reminder: true,
  'final-notice': true,
  other: true,
};
const MAY_HAVE_GONE: Readonly<Record<SendEnded['mayHaveGone'], true>> = {
  none: true,
  one: true,
  any: true,
};
const isOneOf = (values: object, value: string): boolean => Object.hasOwn(values, value);
/** Postgres has a time that never comes, and one before all others. */
const isTime = (value: Date | null): boolean => value === null || !Number.isNaN(value.getTime());

/** Fails when the app cannot have written it. What an approval says has a fingerprint of its own. */
export function toSending(row: SendingRow, letters: readonly LetterRow[]): StoredSending {
  const personId = asPersonId(row.personId);
  const check = (isRight: boolean, place: string): void => {
    if (!isRight) throw new UnreadableSendingError(personId, place);
  };
  check(isTime(row.approvedAt), 'sending.approved_at');
  check(isTime(row.beganAt), 'sending.began_at');
  check(isTime(row.endedAt), 'sending.ended_at');
  const { mayHaveGone } = row;
  check(mayHaveGone === null || isOneOf(MAY_HAVE_GONE, mayHaveGone), 'sending.may_have_gone');
  check((mayHaveGone === null) === (row.endedAt === null), 'sending.may_have_gone');
  check(row.tries >= 0, 'sending.tries');
  for (const letter of letters) {
    check(isOneOf(PARTS, letter.part), 'sending_letter.part');
    check(isOneOf(KINDS, letter.kind), 'sending_letter.kind');
    check(isOneOf(LETTER_STATES, letter.state), 'sending_letter.state');
    check(letter.said === null || ANSWERS.includes(letter.said), 'sending_letter.said');
  }
  return {
    id: asSendId(row.id),
    personId,
    letters: letters.map((letter) => {
      const { given: _given, number: _number, ...rest } = toLetterOfRow(letter);
      return rest;
    }),
    listVersion: row.listVersion,
    profileVersion: row.profileVersion,
    consent: row.consent,
    mailbox: row.mailbox,
    sendAllTheSame: row.sendAllTheSame,
    approvedBy: asAccountId(row.approvedBy),
    approvedAt: row.approvedAt,
    fingerprint: row.fingerprint,
    jobId: asJobId(row.jobId),
    beganAt: row.beganAt ?? undefined,
    tries: row.tries,
    isOneMore: row.isOneMore,
    ended: endedOf(row),
  };
}

function endedOf(row: SendingRow): SendEnded | undefined {
  const { endedAt, mayHaveGone, stopped, stoppedAtFollowUp, stoppedAtRef } = row;
  if (endedAt === null || mayHaveGone === null) return undefined;
  return {
    at: endedAt,
    mayHaveGone,
    ...(stopped === null ? {} : { stopped }),
    ...(stoppedAtRef === null
      ? {}
      : {
          stoppedAt: {
            ref: asRequestRef(stoppedAtRef),
            ...(stoppedAtFollowUp === null ? {} : { followUp: stoppedAtFollowUp }),
          },
        }),
  };
}

export const endedColumns = ({
  at,
  mayHaveGone,
  stopped,
  stoppedAt,
}: SendEnded): Pick<
  SendingRow,
  'endedAt' | 'mayHaveGone' | 'stopped' | 'stoppedAtRef' | 'stoppedAtFollowUp'
> => ({
  endedAt: at,
  mayHaveGone,
  stopped: stopped ?? null,
  stoppedAtRef: stoppedAt?.ref ?? null,
  stoppedAtFollowUp: stoppedAt?.followUp ?? null,
});

type NewSendingRow = typeof schema.sending.$inferInsert;
/** The number after the highest one of the person. Whoever saves an approval holds the person. */
export const nextNumber = (taken: readonly number[]): number => Math.max(0, ...taken) + 1;

export const sendingRow = (approval: Approval, jobId: string, number: number): NewSendingRow => ({
  id: approval.id,
  personId: approval.personId,
  number,
  jobId,
  approvedBy: approval.approvedBy,
  approvedAt: approval.approvedAt,
  listVersion: approval.listVersion,
  profileVersion: approval.profileVersion,
  sendAllTheSame: approval.sendAllTheSame,
  consent: approval.consent,
  mailbox: approval.mailbox,
  fingerprint: approval.fingerprint,
});

export const approvedRows = ({ id, letters }: Approval): LetterRow[] =>
  letters.map((letter, index) => ({
    sendId: id,
    number: index + 1,
    part: letter.part,
    requestRef: letter.ref,
    followUp: letter.followUp ?? null,
    kind: letter.kind,
    brokerName: letter.brokerName,
    fingerprint: letter.fingerprint,
    state: 'waits',
    said: null,
    recipient: null,
    subject: null,
    text: null,
  }));

/** The text goes as soon as somebody knows what became of the letter. */
export const NO_TEXT = { recipient: null, subject: null, text: null };

/** `first` are the first letters that were to go in these sends. */
export const toDoubts = (
  rows: readonly { readonly jobId: string; readonly letter: LetterRow }[],
  first: readonly Pick<LetterRow, 'sendId' | 'requestRef'>[],
): LetterInDoubt[] => {
  const nameOf = (each: Pick<LetterRow, 'sendId' | 'requestRef'>): string =>
    `${each.sendId} ${each.requestRef}`;
  const names = new Set(first.map(nameOf));
  return rows.flatMap(({ jobId, letter }) =>
    toDoubt(jobId, letter, letter.followUp !== null && names.has(nameOf(letter))),
  );
};

function toDoubt(jobId: string, row: LetterRow, isWithFirst: boolean): LetterInDoubt[] {
  const {
    part: _part,
    said: _said,
    given: letter,
    number: _number,
    state,
    ...rest
  } = toLetterOfRow(row);
  const doubt = inDoubt(state);
  if (doubt === undefined) return [];
  const sendId = asSendId(row.sendId);
  return [{ ...rest, sendId, jobId: asJobId(jobId), state: doubt, isWithFirst, letter }];
}

type TriedRow = Pick<SendingRow, 'personId' | 'beganAt' | 'endedAt' | 'tries' | 'isOneMore'>;
export function toTries(
  since: Date,
  { beganAt, endedAt, isOneMore, personId, tries }: TriedRow,
): Tries[] {
  if (beganAt === null) return [];
  // The limit would not hold with one that nobody can count.
  if (!isTime(beganAt)) throw new UnreadableSendingError(personId as PersonId, 'sending.began_at');
  if (!isTime(endedAt)) throw new UnreadableSendingError(personId as PersonId, 'sending.ended_at');
  if (!(tries >= 0)) throw new UnreadableSendingError(personId as PersonId, 'sending.tries');
  if ((endedAt ?? beganAt) < since) return [];
  return [{ beganAt, endedAt: endedAt ?? undefined, count: tries, isOneMore }];
}

/** A letter that is kept, as `keepOnce` compares it. */
export interface KeptRow extends KeptLetter {
  readonly number: number;
}
type StoredLetter = typeof schema.letter.$inferSelect;
export const toKeptRow = (
  row: Pick<
    StoredLetter,
    'number' | 'requestRef' | 'followUp' | 'kind' | 'brokerName' | 'recipient' | 'subject' | 'text'
  >,
): KeptRow => ({
  number: row.number,
  ref: asRequestRef(row.requestRef),
  ...(row.followUp === null ? {} : { followUp: row.followUp }),
  kind: row.kind,
  brokerName: row.brokerName,
  ...(row.recipient === null ? {} : { to: row.recipient }),
  ...(row.subject === null ? {} : { subject: row.subject }),
  text: row.text,
});
