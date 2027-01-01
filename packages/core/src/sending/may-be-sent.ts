import type { AccessDecision } from '../access/authorise.js';
import type { SendId } from '../ids.js';
import type { Person } from '../people/person.js';
import type { TextHash } from '../ports/text-hash.js';
import type { WaitingLetter } from '../ports/upstream.js';
import { saysNoAnswerCame } from '../reading/last-look.js';
import { isKeptBack, type KeptBack } from '../requests/kept-back.js';
import { storedLetter } from '../requests/stored-text.js';
import { approvalFingerprint, consentFingerprint, fingerprintOf } from './fingerprints.js';
import {
  letterName,
  type ApprovedLetter,
  type LetterInDoubt,
  type LetterPart,
  type StoredSending,
  type WhyNotNow,
} from './sending.js';

/** Read all of it anew for each check, and as late as possible. */
export interface SendingNow {
  /**
   * - `start`: nothing was done with the approval yet. All that was shown still has to wait.
   * - `set-aside`: what the person left out is gone. All others have to wait.
   * - `between`: it began, and some may have gone. Nothing new may wait.
   */
  readonly stage: 'start' | 'set-aside' | 'between';
  /** Undefined when there is no such person any more. */
  readonly person: Pick<Person, 'profileVersion' | 'consent'> | undefined;
  /** What whoever approved may do now. Only the owner of a person may send (until #356). */
  readonly access: AccessDecision;
  /** `FolderDetails.versionIn`: the details that upstream has. */
  readonly folderVersion: number | undefined;
  /** From `mailboxFingerprint`. Undefined when no mailbox is connected. */
  readonly mailbox: string | undefined;
  /** `StoredRequests.lettersVersion`. Only `start` looks at it: what is done with the approval changes it. */
  readonly listVersion: string;
  /** From `SendingRepository.listInDoubt`. */
  readonly inDoubt: readonly Pick<LetterInDoubt, 'sendId'>[];
  /** From `RemindersWait`. */
  readonly remindersWait: boolean;
  /**
   * From `KeptBackReminders`. One that still waits although nobody was shown it has to be gone after `start`:
   * a job can have ended between writing it and setting it aside.
   */
  readonly keptBack: KeptBack;
  /** What upstream has waiting now, and not what is stored. */
  readonly waiting: readonly WaitingLetter[];
}

/** A letter that may go, with the fingerprint of what it says now. */
export interface CheckedLetter extends WaitingLetter {
  readonly fingerprint: string;
}

/**
 * A yes of `mayBeSent`, for one approval and for the letters that it looked at. `SendingRepository.begin`
 * needs it. Only the type is exported, and `#letters` keeps everything else from passing for one, so
 * nothing can begin without that look.
 */
class Yes {
  readonly #letters: readonly CheckedLetter[];

  constructor(
    readonly sendId: SendId,
    /** Of the approval. */
    readonly fingerprint: string,
    letters: readonly CheckedLetter[],
    /** A letter still waits that the person set aside. Nothing begins before it is gone. */
    readonly isAnyToSetAside: boolean,
  ) {
    this.#letters = letters;
  }

  /** Those that are to go and still wait, as they are stored and shown. */
  get letters(): readonly CheckedLetter[] {
    return this.#letters;
  }
}
export type SendingYes = Yes;

export type MayBeSent =
  | { readonly ok: true; readonly yes: SendingYes }
  | { readonly ok: false; readonly reason: WhyNotNow };

/**
 * Whether what somebody approved may be sent now. Everything has to be as it was when the page was built.
 * If anything differs, nothing goes, and the person looks again.
 *
 * It does not look at the companies that are chosen now: `sendQueued` gets them, and sends nothing while a
 * letter waits for another one.
 */
export function mayBeSent(sending: StoredSending, now: SendingNow, hash: TextHash): MayBeSent {
  const reason = whyNot(sending, now, hash);
  if (reason !== undefined) return { ok: false, reason };
  const waiting = new Map(now.waiting.map((each) => [letterName(each), each]));
  const stillWaiting = (part: LetterPart): readonly CheckedLetter[] =>
    sending.letters
      .filter((each) => each.part === part)
      .flatMap((each) => {
        const letter = waiting.get(letterName(each));
        if (letter === undefined) return [];
        return [{ ...storedLetter(letter), fingerprint: fingerprintOf(letter, hash) }];
      });
  const isAnyToSetAside = stillWaiting('set-aside').length > 0;
  const yes = new Yes(sending.id, sending.fingerprint, stillWaiting('send'), isAnyToSetAside);
  return { ok: true, yes };
}

function whyNot(sending: StoredSending, now: SendingNow, hash: TextHash): WhyNotNow | undefined {
  const { access, person, stage } = now;
  if (sending.ended !== undefined) return 'used-up';
  if ((sending.beganAt !== undefined) !== (stage === 'between')) return 'used-up';
  if (sending.fingerprint !== approvalFingerprint(sending, hash)) return 'damaged';
  if (person === undefined) return 'no-such-person';
  if (!access.allowed) {
    return access.reason === 'no_such_person' ? 'no-such-person' : 'not-allowed';
  }
  if (access.via !== 'owner') return 'not-allowed';
  // First, because the person has to agree again after a change of the details as well.
  if (person.consent === undefined) return 'no-consent';
  if (person.profileVersion !== sending.profileVersion) return 'details-changed';
  if (consentFingerprint(person.consent, hash) !== sending.consent) return 'consent-changed';
  if (now.folderVersion !== person.profileVersion) return 'folder-behind';
  if (now.mailbox !== sending.mailbox) return 'mailbox-changed';
  if (now.inDoubt.some(({ sendId }) => sendId !== sending.id)) return 'open-question';
  // The removal tool sends everything that waits, so the other letters do not go either.
  if (now.remindersWait && sending.letters.some(isReminderToSend)) return 'look-failed';
  // Nothing is stored under an empty one, so it never says that something is the same.
  if (
    stage === 'start' &&
    (sending.listVersion === '' || now.listVersion !== sending.listVersion)
  ) {
    return 'list-changed';
  }
  return areTheApproved(sending.letters, now, hash) ? undefined : 'letters-differ';
}

/** One that was set aside does not go, and one that goes by hand is not sent from here. */
const isReminderToSend = (letter: ApprovedLetter): boolean =>
  letter.part === 'send' && saysNoAnswerCame(letter);

function areTheApproved(
  approved: readonly ApprovedLetter[],
  { keptBack, stage, waiting: all }: SendingNow,
  hash: TextHash,
): boolean {
  const parts = new Map(approved.map((each) => [letterName(each), each.part]));
  const keptBackHere = all.filter((letter) => isKeptBack(keptBack, letter));
  // None of them is to go, and after `start` none may wait.
  const allowed: readonly (LetterPart | undefined)[] =
    stage === 'start' ? ['set-aside', undefined] : [];
  if (!keptBackHere.every((letter) => allowed.includes(parts.get(letterName(letter))))) {
    return false;
  }
  const waiting = all.filter(
    (letter) => parts.has(letterName(letter)) || !keptBackHere.includes(letter),
  );
  const expected = approved.filter(({ part }) => stage === 'start' || part !== 'set-aside');
  const fingerprints = new Map(expected.map((each) => [letterName(each), each.fingerprint]));
  const names = new Set(waiting.map(letterName));
  return (
    names.size === waiting.length &&
    (stage === 'between' || names.size === fingerprints.size) &&
    waiting.every((letter) => fingerprints.get(letterName(letter)) === fingerprintOf(letter, hash))
  );
}
