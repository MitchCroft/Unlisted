import type { PersonId } from '../ids.js';
import type { JobKind } from '../jobs/job.js';

export interface OpenJobs {
  /**
   * Whether any job of this person waits or runs, or any of this kind when one is given. After a crash, the job that was cut off counts as
   * running for about 2 minutes.
   */
  hasOpenJobs(personId: PersonId, kind?: JobKind): Promise<boolean>;
}
