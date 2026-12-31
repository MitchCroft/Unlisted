import type { Clock, JobRepository, Logger } from '@unlisted/core';
import type { AnswerLimit } from './answer-limit.js';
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
  /** By the mark, because a job can have been started again. */
  private readonly seen = new Map<string, { readonly beat: number; readonly looks: number }>();

  constructor(
    private readonly repository: JobRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly answers: AnswerLimit,
  ) {}

  /** Call this once in each interval between signs of life. `isOurs` knows the marks held here. */
  async look(isOurs: (mark: string) => boolean): Promise<void> {
    const running = await this.answers.ask(() => this.repository.listRunning());
    const others = running.filter(({ mark }) => !isOurs(mark));
    const stillThere = new Set(others.map(({ mark }) => mark));
    for (const mark of this.seen.keys()) if (!stillThere.has(mark)) this.seen.delete(mark);

    for (const job of others) {
      const before = this.seen.get(job.mark);
      const looks = before?.beat === job.beat ? before.looks + 1 : 0;
      this.seen.set(job.mark, { beat: job.beat, looks });
      if (looks < ABANDONED_AFTER_LOOKS) continue;
      // No job begins before a sign of life was saved for it. So without any, it is certain that it never
      // did. With one, it may only have been about to.
      const failure = job.beat === 0 ? 'not-started' : 'cut-off';
      const fail = (): Promise<boolean> =>
        this.repository.failAbandoned(job, this.clock.now(), failure);
      if (await this.answers.ask(fail)) {
        this.logger.warn(
          'A job was cut off: the app that ran it gave no sign of life any more. It counts as failed',
          { jobId: job.id },
        );
      }
    }
  }
}
