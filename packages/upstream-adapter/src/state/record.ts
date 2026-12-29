import { createHash } from 'node:crypto';
import type { UpstreamRecord, UpstreamRequest } from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import { decode, isStrings, own, parseJsonRecord } from './json.js';
import { sentLetter, waitingLetters } from './letters.js';
import { viewState } from './parse-state.js';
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
  const view = viewState(state);
  const mailRead = own(state, 'read') ?? [];
  if (!isStrings(mailRead)) throw new DamagedStateError('its list of read mail is not one');
  return {
    requests: view.requests.map(toUpstreamRequest),
    waiting: waitingLetters(state, view),
    mailRead,
  };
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
