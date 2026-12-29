import type { Clock, JobId, JobRepository, Logger } from '@unlisted/core';
import { ABANDONED_AFTER_LOOKS } from './job-limits.js';

/**
 * Finds running jobs that nobody runs any more, because the app stopped or crashed or never heard
 * that its claim had worked, and marks them as failed. It never starts them again: nobody knows how
 * far they came, and a repeat could write to brokers twice.
 *
 * It compares no times, because the clocks of two processes can differ and be set. It looks again and
 * again whether the job has given a new sign of life, and counts the looks.
 */
export class AbandonedJobs {
  private readonly seen = new Map<JobId, { readonly beat: number; readonly looks: number }>();

  constructor(
    private readonly repository: JobRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  /** Call this once in each interval between signs of life. `isOurs` names the jobs held here. */
  async look(isOurs: (jobId: JobId) => boolean): Promise<void> {
    const running = await this.repository.listRunning();
    const others = running.filter(({ id }) => !isOurs(id));
    const stillThere = new Set(others.map(({ id }) => id));
    for (const id of this.seen.keys()) if (!stillThere.has(id)) this.seen.delete(id);

    for (const job of others) {
      const before = this.seen.get(job.id);
      const looks = before?.beat === job.beat ? before.looks + 1 : 0;
      this.seen.set(job.id, { beat: job.beat, looks });
      if (looks < ABANDONED_AFTER_LOOKS) continue;
      if (await this.repository.failAbandoned(job, this.clock.now())) {
        this.logger.warn(
          'A job was cut off: the app that ran it gave no sign of life any more. It counts as failed',
          { jobId: job.id },
        );
      }
    }
  }
}
