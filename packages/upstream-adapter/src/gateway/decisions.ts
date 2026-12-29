import type { LetterId, RequestRef, UpstreamRecord, UpstreamRequest } from '@unlisted/core';
import { isStrings, own } from '../state/json.js';
import { refused, unexpected } from './decisions-refusal.js';
import { ask, decide, requestOf } from './decisions-upstream.js';
import type { PersonJob } from './job.js';

export { listForms, reportForm } from './decisions-forms.js';
export { addReply } from './decisions-replies.js';

// Upstream does more than it was asked when a name is not exactly that of something that waits. For
// `skip`, a text that is no reference is part of a broker's name, and the reference of a letter that
// went stands for its follow-up. `sent` takes "all". So both go on only if the record has the letter.

export async function setAside(job: PersonJob, letter: LetterId): Promise<void> {
  const text = nameOf(letter);
  await decide(job, async (upstream, record) => {
    const request = waitingRequest(record, letter);
    const isFirst = letter.followUp === undefined;
    if (isFirst && (request.state !== 'draft' || request.sentAt !== undefined)) {
      throw refused('upstream cannot set this aside, because a letter of the request went before');
    }
    // Upstream leaves out the broker, and all that waits for it goes.
    if (isFirst && isMoreWaitingFor(record, request)) {
      throw refused('something of another request waits for the same broker');
    }
    const answer = await ask(upstream, 'fdb_skip_brokers', { text });
    const brokers = own(answer, 'brokers');
    const isDone = isFirst
      ? isStrings(brokers) && brokers.length === 1
      : isOnly(own(answer, 'set_aside'), nameInAnswer(letter));
    if (!isDone) throw unexpected('fdb_skip_brokers');
  });
}

export async function markSent(job: PersonJob, letter: LetterId): Promise<void> {
  const refs = nameOf(letter);
  await decide(job, async (upstream, record) => {
    waitingRequest(record, letter);
    if (letter.followUp === undefined && hasFollowUp(record, letter.ref)) {
      throw refused('upstream would also record the follow-ups of this request as sent');
    }
    const answer = await ask(upstream, 'fdb_mark_sent', { refs });
    if (!isOnly(own(answer, 'marked_sent'), nameInAnswer(letter))) {
      throw unexpected('fdb_mark_sent');
    }
  });
}

/** As upstream writes them. It ignores capitals and spaces, and takes a comma for the next name. */
const LETTER_NAME = /^req-[0-9a-f]{8}(?::[0-9a-z_-]+)?$/;

/** Upstream's name for one letter: the reference of its request, and which follow-up it is. */
function nameOf({ ref, followUp }: LetterId): string {
  const name = followUp === undefined ? ref : `${ref}:${followUp}`;
  if (!LETTER_NAME.test(name)) throw refused('this is not the name of a letter');
  return name;
}

const nameInAnswer = ({ ref, followUp }: LetterId): string =>
  followUp === undefined ? ref : `${ref} (${followUp})`;

/** The request of this letter or form, if that still waits. */
function waitingRequest(record: UpstreamRecord, { ref, followUp }: LetterId): UpstreamRequest {
  const request = requestOf(record, ref);
  const waits =
    followUp === undefined && request.via === 'form'
      ? isFormWaiting(request)
      : record.waiting.some((letter) => letter.ref === ref && letter.followUp === followUp);
  if (!waits) throw refused('this letter does not wait any more');
  return request;
}

const isFormWaiting = ({ state }: UpstreamRequest): boolean =>
  state === 'draft' || state === 'form';

const hasFollowUp = ({ waiting }: UpstreamRecord, ref: RequestRef): boolean =>
  waiting.some((letter) => letter.ref === ref && letter.followUp !== undefined);

/** Whether anything waits for this broker, or for its form, but the first letter of this request. */
const isMoreWaitingFor = (record: UpstreamRecord, { ref, brokerKey }: UpstreamRequest): boolean =>
  record.requests.some(
    (each) =>
      each.brokerKey === brokerKey &&
      (hasFollowUp(record, each.ref) || (each.ref !== ref && isFormWaiting(each))),
  );

const isOnly = (value: unknown, only: string): boolean =>
  isStrings(value) && value.length === 1 && value[0] === only;
