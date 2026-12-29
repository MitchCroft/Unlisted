import { createHash } from 'node:crypto';
import type { UpstreamRecord, UpstreamRequest } from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import { decode, isRecord, isStrings, own, parseJsonRecord, type JsonRecord } from './json.js';
import { waitingLetters } from './letters.js';
import { viewState } from './parse-state.js';
import { sentLetter } from './sent-letter.js';
import { readStateFile } from './state-file.js';
import type { RequestView } from './state-view.js';
import { asUpstreamUses } from './upstream-text.js';

/** The record in one person's folder, or undefined when upstream has saved nothing there. */
export async function readUpstreamRecord(home: string): Promise<UpstreamRecord | undefined> {
  const bytes = await readStateFile(home);
  if (bytes === undefined) return undefined;
  const fingerprint = createHash('sha256').update(bytes).digest('hex');
  return { fingerprint, ...parseUpstreamRecord(decode(bytes)) };
}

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
  return {
    requests: view.requests.map(toUpstreamRequest),
    waiting: waitingLetters(state, view),
    mailRead,
  };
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

/** Names each field, so that nothing else leaves the adapter, such as a path of a person's folder. */
function toUpstreamRequest(request: RequestView): UpstreamRequest {
  const { ref, brokerKey, brokerName, state, via, log, sendRefused } = request;
  const { law, sentAt, dueAt, remindedAt, noticeDueAt, theirRef, bouncedTo } = request;
  const letter = sentLetter(request);
  return {
    ...{ ref, brokerKey, brokerName, state, via, log, sendRefused },
    ...(law === undefined ? {} : { law }),
    ...(sentAt === undefined ? {} : { sentAt }),
    ...(dueAt === undefined ? {} : { dueAt }),
    ...(remindedAt === undefined ? {} : { remindedAt }),
    ...(noticeDueAt === undefined ? {} : { noticeDueAt }),
    ...(theirRef === undefined ? {} : { theirRef }),
    ...(bouncedTo === undefined ? {} : { bouncedTo }),
    ...(letter === undefined ? {} : { sentLetter: letter }),
    ...(via === 'form' && request.body !== undefined
      ? { formText: asUpstreamUses(request.body) }
      : {}),
  };
}
