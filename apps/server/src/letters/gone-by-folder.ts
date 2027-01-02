import {
  describeError,
  letterName,
  type LetterId,
  type LetterInDoubt,
  type Logger,
  type OpenJobs,
  type PersonId,
} from '@unlisted/core';
import type { HoldOf } from '../requests/request-answers.js';

/**
 * Those of these letters that have gone by now, from what the removal tool has noted. It comes from the jobs,
 * because only they have the folder of a person. Throws when that cannot be read.
 */
export type WentSoFar = (
  personId: PersonId,
  letters: readonly LetterInDoubt[],
) => Promise<readonly LetterId[]>;

/** Both come from the jobs. */
export interface LettersFromJobs {
  readonly holdOf: HoldOf;
  readonly wentSoFar: WentSoFar;
}

export interface GoneByFolderParts {
  readonly openJobs: Pick<OpenJobs, 'hasOpenJobs'>;
  readonly logger: Logger;
}

/**
 * After a send that was cut off, which letters in doubt have gone for certain. They are stored as gone only when an
 * admin has looked at the folder, and nothing can be sent before that. So until then the pages say it, and nobody is
 * asked about them. Without a hold, the next job stores it.
 */
export class GoneByFolder {
  /** For whom the log says that it could not be read. */
  private readonly reported = new Set<PersonId>();

  constructor(private readonly parts: GoneByFolderParts) {}

  /**
   * The names of those that have gone. `unreadable` while nobody can tell: then any of them may have gone for
   * certain, so none of them is unknown, and no answer about them counts.
   */
  async of(
    personId: PersonId,
    letters: readonly LetterInDoubt[],
    { holdOf, wentSoFar }: LettersFromJobs,
  ): Promise<ReadonlySet<string> | 'unreadable'> {
    // Of the others somebody has said already that they went.
    const asked = letters.filter(({ state }) => state !== 'to-mark');
    if (asked.length === 0) return new Set();
    const hold = await holdOf(personId);
    // A folder that cannot be read counts as lost.
    if (hold?.why === 'lost') return 'unreadable';
    // While a job waits or runs, nobody can say whether the work is on hold.
    if (hold === undefined && !(await this.parts.openJobs.hasOpenJobs(personId))) return new Set();
    try {
      const gone = await wentSoFar(personId, asked);
      this.reported.delete(personId);
      return new Set(gone.map(letterName));
    } catch (error) {
      this.report(personId, error);
      return 'unreadable';
    }
  }

  /** Once until it can be read again. A page asks each second. */
  private report(personId: PersonId, error: unknown): void {
    if (this.reported.has(personId)) return;
    this.reported.add(personId);
    this.parts.logger.warn(
      'The folder of a person cannot be read, so nobody knows which letters went for certain after a ' +
        'send that was cut off. No answer about them counts until it can be',
      { personId, ...describeError(error) },
    );
  }
}
