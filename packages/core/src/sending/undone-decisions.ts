import { asRequestRef, type JobId } from '../ids.js';
import { checkJobArguments, type JobArguments } from '../jobs/job-arguments.js';
import type { TextHash } from '../ports/text-hash.js';
import type { LetterId } from '../ports/upstream.js';
import { stableText } from '../requests/stored-text.js';
import { letterName } from './sending.js';

/** What a job of the kind `act` can do with a letter. */
export type LetterAction = 'set-aside' | 'mark-sent';

/**
 * Somebody set a letter aside or said "I sent this myself", and the job for it failed, was cut off or ran out
 * of time. What they said still counts. If the letter waits all the same, it does not go in silence.
 */
export interface UndoneDecision {
  readonly jobId: JobId;
  readonly action: LetterAction;
  /** Undefined when it cannot be read any more. Then it can be any letter of the person. */
  readonly letter: LetterId | undefined;
}

/** A job of the kind `act` as it is stored. The last two can be damaged. */
export interface StoredActJob {
  readonly id: JobId;
  readonly state: unknown;
  readonly arguments: unknown;
}

export const isAbout = ({ letter }: UndoneDecision, its: LetterId): boolean =>
  letter === undefined || letterName(letter) === letterName(its);

/**
 * What the jobs of a person have left undone, from all their jobs of the kind `act`, the one that began first
 * in front. Once a job has set a letter aside or marked it, nothing from before is open about that letter.
 *
 * What went by the app is not here: such a letter is in doubt, and `SendingRepository` knows it.
 */
export function undoneDecisions(jobs: readonly StoredActJob[]): readonly UndoneDecision[] {
  let undone: readonly UndoneDecision[] = [];
  for (const job of jobs) {
    if (job.state === 'queued' || job.state === 'running') continue;
    const its = decisionsOf(job);
    if (job.state !== 'done') undone = [...undone, ...its];
    else {
      const done = new Set(its.flatMap(({ letter }) => (letter ? [letterName(letter)] : [])));
      undone = undone.filter(({ letter }) => letter === undefined || !done.has(letterName(letter)));
    }
  }
  return undone;
}

function decisionsOf({ arguments: about, id: jobId }: StoredActJob): readonly UndoneDecision[] {
  const read = readArguments(about);
  // The worst that it can have been: a letter that somebody sent.
  if (read?.action === undefined) return [{ jobId, action: 'mark-sent', letter: undefined }];
  const { action, letters = [] } = read;
  if (action === 'report-form' || action === 'decline-details') return [];
  // Whoever pasted an answer said of these that they had sent them.
  const decided = action === 'add-reply' ? 'mark-sent' : action;
  return letters.map((name) => ({ jobId, action: decided, letter: letterNamed(name) }));
}

function readArguments(value: unknown): JobArguments | undefined {
  try {
    checkJobArguments(value as JobArguments);
    return value as JobArguments;
  } catch {
    return undefined;
  }
}

/** From how `JobArguments.letters` has it. */
function letterNamed(name: string): LetterId {
  const [ref = '', followUp] = name.split(':');
  return { ref: asRequestRef(ref), ...(followUp === undefined ? {} : { followUp }) };
}

/**
 * The version of the list as a page gets it. While something was left undone about letters that wait, it is
 * another one than what is stored, so a page from before that was known cannot be approved.
 */
export function listVersionShown(
  lettersVersion: string,
  /** Those about letters that wait. */
  undone: readonly UndoneDecision[],
  hash: TextHash,
): string {
  if (lettersVersion === '' || undone.length === 0) return lettersVersion;
  const jobs = [...new Set(undone.map(({ jobId }) => jobId))].sort();
  return `${lettersVersion}.${hash.sha256(stableText(jobs)).slice(0, 32)}`;
}
