import {
  areSameLetters,
  isKeptBack,
  type KeptBack,
  type LetterId,
  type RequestRef,
  type ShownLetter,
  type UpstreamRecord,
  type UpstreamRequest,
} from '@unlisted/core';
import type { McpSession } from '../mcp/index.js';
import { isStrings, own } from '../state/json.js';
import { refused, unexpected } from './decisions-refusal.js';
import { ask, decide, requestOf, requestWithLetters } from './decisions-upstream.js';
import type { PersonJob } from './job.js';

export { listForms, reportForm } from './decisions-forms.js';
export { addReply } from './decisions-replies.js';

// Upstream does more than it was asked when a name is not exactly that of something that waits. For
// `skip`, a text that is no reference is part of a broker's name, and the reference of a letter that
// went stands for its follow-up. `sent` takes "all". So both go on only if the record has the letter,
// and has it as the person was shown it.

export async function setAside(job: PersonJob, shown: ShownLetter): Promise<void> {
  const letter = idOf(shown);
  await decide(job, asShown(shown), async (upstream, record) => {
    const request = requestOf(record, letter.ref);
    const isFirst = letter.followUp === undefined;
    if (isFirst && request.state !== 'draft') {
      throw refused(
        'upstream cannot set aside a form that it wrote after a letter or another form',
      );
    }
    if (isFirst && request.sentAt !== undefined) {
      throw refused('upstream cannot set this aside, because a letter of the request went before');
    }
    // Upstream leaves out the broker, and all that waits for it goes.
    if (isFirst && isMoreWaitingFor(record, request)) {
      throw refused('something of another request waits for the same broker');
    }
    if (!isFirst) return setFollowUpAside(upstream, letter);
    const answer = await ask(upstream, 'fdb_skip_brokers', { text: nameOf(letter) });
    const brokers = own(answer, 'brokers');
    if (!isStrings(brokers) || brokers.length !== 1) throw unexpected('fdb_skip_brokers');
  });
}

/** For a follow-up that waits in the record as the last call left it. */
async function setFollowUpAside(upstream: McpSession, letter: LetterId): Promise<void> {
  const answer = await ask(upstream, 'fdb_skip_brokers', { text: nameOf(letter) });
  if (!isOnly(own(answer, 'set_aside'), nameInAnswer(letter))) throw unexpected('fdb_skip_brokers');
}

/**
 * Sets aside each reminder that waits and must not go, and gives their requests. Upstream writes them again
 * each time. One that became a form waits nowhere, and nothing sends it.
 */
export async function setRemindersAside(
  job: PersonJob,
  upstream: McpSession,
  keptBack: KeptBack,
): Promise<ReadonlySet<string>> {
  const letters = job.leftRecord().waiting.filter((letter) => isKeptBack(keptBack, letter));
  for (const letter of letters) await setFollowUpAside(upstream, letter);
  return new Set<string>(letters.map(({ ref }) => ref));
}

export async function markSent(job: PersonJob, shown: ShownLetter): Promise<void> {
  const letter = idOf(shown);
  await decide(job, asShown(shown), async (upstream, record) => {
    if (letter.followUp === undefined && hasFollowUp(record, letter.ref)) {
      throw refused('upstream would also record the follow-ups of this request as sent');
    }
    const answer = await ask(upstream, 'fdb_mark_sent', { refs: nameOf(letter) });
    if (!isOnly(own(answer, 'marked_sent'), nameInAnswer(letter))) {
      throw unexpected('fdb_mark_sent');
    }
  });
}

/** As upstream writes them. It ignores capitals and spaces, and takes a comma for the next name. */
const LETTER_NAME = /^req-[0-9a-f]{8}(?::[0-9a-z_-]+)?$/;

/** Which letter this is. Refuses what is not the name of one, before upstream is started. */
function idOf(shown: ShownLetter): LetterId {
  const letter = 'formText' in shown ? { ref: shown.ref } : shown;
  if (!LETTER_NAME.test(nameOf(letter))) throw refused('this is not the name of a letter');
  return letter;
}

/** Upstream's name for one letter: the reference of its request, and which follow-up it is. */
const nameOf = ({ ref, followUp }: LetterId): string =>
  followUp === undefined ? ref : `${ref}:${followUp}`;

const nameInAnswer = ({ ref, followUp }: LetterId): string =>
  followUp === undefined ? ref : `${ref} (${followUp})`;

/** Finds the request of this letter or form, if that waits and is still what the person was shown. */
const asShown =
  (shown: ShownLetter) =>
  (record: UpstreamRecord): unknown => {
    const found = requestWithLetters(record, shown.ref);
    const [request, letters] = found;
    let isSame: boolean;
    if ('formText' in shown) {
      if (!isFormWaiting(request)) throw notWaiting();
      isSame = request.formText === shown.formText;
    } else {
      const letter = letters.find(({ followUp }) => followUp === shown.followUp);
      if (letter === undefined) throw notWaiting();
      isSame = areSameLetters([letter], [shown]);
    }
    if (!isSame) throw refused('what waits is not what the person was shown');
    return found;
  };

const notWaiting = (): Error => refused('this letter or form does not wait any more');

const isFormWaiting = ({ state }: UpstreamRequest): boolean =>
  state === 'draft' || state === 'form';

const hasFollowUp = ({ waiting }: UpstreamRecord, ref: RequestRef): boolean =>
  waiting.some((letter) => letter.ref === ref && letter.followUp !== undefined);

/** Whether anything waits for this broker, or for its form, but the first letter of this request. */
export const isMoreWaitingFor = (
  record: UpstreamRecord,
  { ref, brokerKey }: UpstreamRequest,
): boolean =>
  record.requests.some(
    (each) =>
      each.brokerKey === brokerKey &&
      (hasFollowUp(record, each.ref) || (each.ref !== ref && isFormWaiting(each))),
  );

const isOnly = (value: unknown, only: string): boolean =>
  isStrings(value) && value.length === 1 && value[0] === only;
