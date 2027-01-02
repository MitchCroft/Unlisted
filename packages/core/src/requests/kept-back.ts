import type { RequestRef } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { LetterId } from '../ports/upstream.js';
import type { LastAnswer } from '../replies/meaning.js';

/**
 * Why no reminder goes to the company of a request. Upstream would write one again and again, so the app
 * remembers it and takes each one out (#289). `REASONS` of the databases says which one counts when there
 * are several. None of them takes another one away.
 */
export type KeptBackReason =
  /** The person set the reminder aside. */
  | 'left-out'
  /**
   * Somebody said that an answer means that it is over, or that the company refuses (`standingOf`, #523). It is
   * never stored as a reason: it holds for as long as that stands.
   */
  | 'said'
  /** What was stored is damaged, so nobody can tell whether they did. */
  | 'unclear';

export interface KeptBackReminder {
  readonly reason: KeptBackReason;
  /** Undefined when nobody knows. */
  readonly since: Date | undefined;
}

/** The reminders of one person that do not go. */
export interface KeptBack {
  readonly requests: ReadonlyMap<RequestRef, KeptBackReminder>;
  /**
   * Where something is damaged. Nobody can tell then which request it is about, so none of the person's
   * reminders goes until somebody undoes it (`RequestRepository.letReminderGo`).
   */
  readonly damaged: readonly string[];
  /**
   * The newest answer of each request that is more than a receipt, with what somebody said that it means. Left
   * out when there is none. It is here because it has to be from the same moment as the reasons above.
   */
  readonly answers?: ReadonlyMap<RequestRef, LastAnswer>;
}

/** For somebody who never set any aside. */
export const NOTHING_KEPT_BACK: KeptBack = { requests: new Map(), damaged: [] };

/** Upstream's name for a reminder, as `LetterId.followUp` has it. */
const REMINDER = 'reminder';
const isReminder = ({ followUp }: Pick<LetterId, 'followUp'>): boolean => followUp === REMINDER;

/** Undefined when a reminder may go to the company of this request. */
export const whyKeptBack = (kept: KeptBack, ref: RequestRef): KeptBackReminder | undefined =>
  kept.requests.get(ref) ??
  (kept.damaged.length === 0 ? undefined : { reason: 'unclear', since: undefined });

/** What somebody said that the newest answer of this request means. */
export const meaningOf = ({ answers }: KeptBack, ref: RequestRef): LastAnswer['said'] =>
  answers?.get(ref)?.said;

/** Whether this is a reminder that must not go. */
export const isKeptBack = (kept: KeptBack, letter: LetterId): boolean =>
  isReminder(letter) && whyKeptBack(kept, letter.ref) !== undefined;

/**
 * Those that somebody gets to see. A reminder that is kept back can still be among what is stored: a job can
 * end after upstream wrote it and before the app took it out.
 */
export const withoutKeptBack = <Letter extends LetterId>(
  letters: readonly Letter[],
  kept: KeptBack,
): readonly Letter[] => letters.filter((letter) => !isKeptBack(kept, letter));

/** The requests whose reminder somebody leaves out with an approval. */
export const remindersLeftOut = (
  letters: readonly (LetterId & { readonly part: string })[],
): readonly RequestRef[] =>
  letters.filter((each) => each.part === 'set-aside' && isReminder(each)).map(({ ref }) => ref);

/** The same for an `act` job, which has the letters by upstream's names. */
export const remindersLeftOutBy = ({ action, letters = [] }: JobArguments): readonly string[] =>
  action === 'set-aside'
    ? letters
        .filter((name) => name.endsWith(`:${REMINDER}`))
        .map((name) => name.split(':', 1)[0] ?? '')
    : [];
