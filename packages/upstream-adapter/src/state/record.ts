import { createHash } from 'node:crypto';
import type { AnswersFrom, PerhapsNotSent, UpstreamRecord, UpstreamRequest } from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import { answersFromReader } from './answers-from.js';
import { followUpReader, replyLines, wentLines, type FollowUps } from './follow-ups.js';
import { readHistoryLine } from './history-line.js';
import {
  decode,
  flag,
  isRecord,
  isStrings,
  own,
  parseJsonRecord,
  type JsonRecord,
} from './json.js';
import { waitingLetters } from './letters.js';
import { viewState } from './parse-state.js';
import { perhapsNotSent, sentLetter } from './sent-letter.js';
import { readRecordFile, readStateFile } from './state-file.js';
import type { RequestView } from './state-view.js';
import { setAsideLine, textDetailsReader } from './text-details.js';
import { asUpstreamUses } from './upstream-text.js';

/** The record in one person's folder, or undefined when upstream has saved nothing there. */
export async function readUpstreamRecord(home: string): Promise<UpstreamRecord | undefined> {
  return toRecord(await readStateFile(home));
}

/**
 * The place in the person's details, as upstream has it. Undefined when it has no details of them, or none
 * with a place.
 */
export async function readPlace(home: string): Promise<unknown> {
  const bytes = await readStateFile(home);
  const profile = bytes && own(parseJsonRecord(decode(bytes)), 'profile');
  return isRecord(profile) ? own(profile, 'place') : undefined;
}

/** The record in this file, or undefined when there is no such file. */
export async function readRecordAt(file: string): Promise<UpstreamRecord | undefined> {
  return toRecord(await readRecordFile(file));
}

const toRecord = (bytes: Buffer | undefined): UpstreamRecord | undefined =>
  bytes && { fingerprint: fingerprintOf(bytes), ...parseUpstreamRecord(decode(bytes)) };

/** The `fingerprint` of a record, from the bytes of its file. */
export const fingerprintOf = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

/** The text of `state.json` as the port gives it to the rest of the app. */
export function parseUpstreamRecord(text: string): Omit<UpstreamRecord, 'fingerprint'> {
  const state = parseJsonRecord(text);
  // Upstream writes these with every save. Without them it would start over as for a new person.
  if (!['profile', 'brokers', 'requests'].every((key) => Object.hasOwn(state, key))) {
    throw new DamagedStateError('a part that upstream always writes is not in it');
  }
  const view = viewState(state);
  for (const request of view.requests) checkSentAt(state, request);
  const mailRead = own(state, 'read') ?? [];
  if (!isStrings(mailRead)) throw new DamagedStateError('its list of read mail is not one');
  const waiting = waitingLetters(state, view);
  const followUpsOf = followUpReader(state, view, waiting);
  const answersFrom = answersFromReader(state);
  const detailsOf = textDetailsReader(state, view);
  const brokers = own(state, 'brokers');
  return {
    requests: view.requests.map((request) => ({
      ...toUpstreamRequest(request, followUpsOf(request), addressOf(brokers, request)),
      ...given(answersFrom(request.brokerKey)),
      ...noLongerHandled(state, request),
      ...detailsOf(request),
    })),
    waiting,
    mailRead,
  };
}

const given = (answersFrom: AnswersFrom | undefined): Pick<UpstreamRequest, 'answersFrom'> =>
  answersFrom === undefined ? {} : { answersFrom };

/** Off its list, upstream sends a broker nothing, and a skipped one still gets what waits. So that one counts. */
function noLongerHandled(
  state: JsonRecord,
  { brokerKey }: RequestView,
): Pick<UpstreamRequest, 'noLongerHandled'> {
  const broker = own(own(state, 'brokers') as JsonRecord, brokerKey);
  if (isRecord(broker) && flag(broker, 'left_out', 'a broker')) {
    return { noLongerHandled: 'off-the-list' };
  }
  const skipped = own(state, 'skip');
  const isSkipped = Array.isArray(skipped) && skipped.includes(brokerKey);
  return isSkipped ? { noLongerHandled: 'left-out' } : {};
}

/** Upstream always writes a number, 0 for "not yet". An odd one must not make a letter look unsent. */
function checkSentAt(state: JsonRecord, { ref, sentAt }: RequestView): void {
  const requests = own(state, 'requests');
  const request = isRecord(requests) ? own(requests, ref) : undefined;
  const saved = isRecord(request) ? own(request, 'sent_at') : undefined;
  if (saved !== 0 && (saved === undefined || sentAt === undefined)) {
    throw new DamagedStateError('a request does not say when it was sent');
  }
}

/** Where upstream writes to this company, as it asks itself: to any text that is not empty. */
function addressOf(brokers: unknown, { brokerKey }: RequestView): string | undefined {
  const broker = isRecord(brokers) ? own(brokers, brokerKey) : undefined;
  const email = isRecord(broker) ? own(broker, 'email') : undefined;
  return typeof email === 'string' && email !== '' ? email : undefined;
}

/** Names each field, so that nothing else leaves the adapter, such as a path of a person's folder. */
function toUpstreamRequest(
  request: RequestView,
  { answer, reminder }: FollowUps,
  address: string | undefined,
): UpstreamRequest {
  const { ref, brokerKey, brokerName, state, via, log, sendRefused } = request;
  const { law, sentAt, dueAt, remindedAt, noticeDueAt, theirRef, bouncedTo } = request;
  const letter = sentLetter(request);
  const reminderAfterDays = daysBetween(sentAt, dueAt);
  const went = wentLines(log);
  const notSent = perhapsNotSent(request, address);
  const setAside = setAsideLine(log);
  const replies = replyLines(log, address !== undefined);
  return {
    ...{ ref, brokerKey, brokerName, state, via, log, sendRefused, answer, reminder },
    ownPhoneCompany: brokerKey.startsWith('tel-'),
    ...(reminderAfterDays === undefined ? {} : { reminderAfterDays }),
    ...(law === undefined ? {} : { law }),
    ...(sentAt === undefined ? {} : { sentAt }),
    ...(dueAt === undefined ? {} : { dueAt }),
    ...(remindedAt === undefined ? {} : { remindedAt }),
    ...(noticeDueAt === undefined ? {} : { noticeDueAt }),
    ...(theirRef === undefined ? {} : { theirRef }),
    ...(bouncedTo === undefined ? {} : { bouncedTo }),
    ...(letter === undefined ? {} : { sentLetter: letter }),
    ...(request.sentIds.length === 0 ? {} : { letterIds: request.sentIds }),
    ...(went.length === 0 ? {} : { wentLines: went }),
    ...(replies.length === 0 ? {} : { replyLines: replies }),
    ...(setAside === undefined ? {} : { setAside }),
    ...(notSent === undefined ? {} : { perhapsNotSent: toShown(notSent) }),
    ...(log.some((line) => readHistoryLine(line).isIdDemandOfForm) ? { formDemandsId: true } : {}),
    ...(via === 'form' && request.body !== undefined
      ? { formText: asUpstreamUses(request.body) }
      : {}),
  };
}

/** With the texts as upstream sends them, like those of the letters that wait. */
const toShown = ({ letter, ...rest }: PerhapsNotSent): PerhapsNotSent => ({
  ...rest,
  ...(letter && {
    letter: {
      to: letter.to,
      subject: asUpstreamUses(letter.subject),
      text: asUpstreamUses(letter.text),
    },
  }),
});

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** Rounded, because upstream looks at its clock once for each of the two. */
function daysBetween(from: Date | undefined, to: Date | undefined): number | undefined {
  if (from === undefined || to === undefined) return undefined;
  const days = Math.round((to.getTime() - from.getTime()) / DAY_IN_MS);
  return days > 0 ? days : undefined;
}
