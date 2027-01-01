import type { Job, JobHandler, JobHandlers, JobId, LettersWritten } from '@unlisted/core';

/**
 * How many letters each job that is at work has written so far, for the page that waits for it. Only this
 * process knows, and only while the job is at work: after a restart there is no number until the next letters.
 */
export class LettersSoFar {
  /** Only of jobs that are at work, so there are never more than a few. */
  private readonly counts = new Map<JobId, number>();

  /** Undefined until there is one, and again once the job is over. */
  of({ id, state }: Pick<Job, 'id' | 'state'>): number | undefined {
    return state === 'running' ? this.counts.get(id) : undefined;
  }

  /** The same handlers. The number of a job goes when its handler ends, however it ends. */
  around(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        {
          run: async (job, hold) => {
            try {
              return await handler.run(job, hold);
            } finally {
              this.counts.delete(job.id);
            }
          },
        } satisfies JobHandler,
      ]),
    );
  }

  /** For the gateway, which says it after each part that it has written. */
  countFor(jobId: JobId): LettersWritten {
    return (letters) => {
      this.counts.set(jobId, letters);
    };
  }
}
