import type { PersonId } from '../ids.js';

export interface OpenJobs {
  /**
   * Whether any job of this person waits or runs. After a crash, the job that was cut off counts as
   * running for about 2 minutes.
   */
  hasOpenJobs(personId: PersonId): Promise<boolean>;
}
