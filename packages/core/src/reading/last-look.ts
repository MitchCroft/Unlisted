import type { JobId } from '../ids.js';
import type { JobFailure } from '../jobs/job-failure.js';
import type { WaitingLetter } from '../ports/upstream.js';

/** How the last look into the mailbox of a person went. It holds nothing of any mail. */
export interface LastLook {
  readonly jobId: JobId;
  readonly startedAt: Date;
  /** False while it is on. So a look that was cut off counts as one that failed. */
  readonly gotToEnd: boolean;
  /** Undefined when it got to its end, when it is still on, and when nobody could say. */
  readonly whyNot: JobFailure | undefined;
  readonly newReplies: number;
  /** How many mails changed nothing. */
  readonly unclearMail: number;
  /** There were more texts than one look fetches. */
  readonly hadMore: boolean;
  /** When the owner said since then that they looked themselves, and that there is no answer. */
  readonly lookedMyselfAt: Date | undefined;
}

/**
 * Whether reminders wait: the last look did not get to its end, so a company may have answered without
 * anybody knowing. It ends with a look that works, or when the owner says that they looked themselves. For
 * somebody whose mailbox nobody has looked into yet, nothing waits.
 */
export const mustRemindersWait = (
  look: Pick<LastLook, 'gotToEnd' | 'lookedMyselfAt'> | undefined,
): boolean => look !== undefined && !look.gotToEnd && look.lookedMyselfAt === undefined;

/** Whether this letter says that the company has not answered. */
export const saysNoAnswerCame = ({ kind }: Pick<WaitingLetter, 'kind'>): boolean =>
  kind === 'reminder' || kind === 'final-notice';
