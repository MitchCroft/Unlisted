import type { Clock, Events, JobRepository, Logger, UntoldJob } from '@unlisted/core';
import type { AnswerLimit } from './answer-limit.js';
import { describeError } from './describe-error.js';

/** Who is near the person, whose they are, what each of them may do, and the message. */
const QUESTIONS = 4;

/**
 * Raises `job_failed` for every failed job, however it ended and whichever process ended it. The database
 * remembers for which jobs that is still to do, so a crash or an outage in between loses none. It has only
 * one message for each job, so two processes can do this at the same moment, and it can be done again after
 * an answer was lost (docs/architecture/decisions/0022-why-a-job-failed.md).
 */
export class UntoldFailures {
  /** The causes that are in the log since it last worked. */
  private readonly logged = new Set<string>();

  constructor(
    private readonly repository: Pick<JobRepository, 'listUntold' | 'markTold'>,
    private readonly events: Pick<Events, 'raise'>,
    private readonly clock: Clock,
    private readonly logger: Logger,
    /** One of its own, so that it never takes a call that a running job needs for its signs of life. */
    private readonly answers: AnswerLimit,
  ) {}

  /** Never fails. What did not work is still to do the next time. */
  async tell(mayGoOn: () => boolean): Promise<void> {
    let isAllTold = true;
    try {
      for (const job of await this.answers.ask(() => this.repository.listUntold())) {
        if (!mayGoOn()) return;
        try {
          await this.tellOf(job);
        } catch (error) {
          // It may be about this one alone, so the others are told all the same.
          isAllTold = false;
          this.report('Nobody could be told yet that a job failed', error, { jobId: job.id });
        }
      }
    } catch (error) {
      isAllTold = false;
      this.report('The app could not look for failed jobs of which nobody was told yet', error);
    }
    if (isAllTold) this.logged.clear();
  }

  private async tellOf({ id, personId, failure }: UntoldJob): Promise<void> {
    await this.answers.ask(
      () => this.events.raise(personId, id, [{ kind: 'job_failed', payload: { reason: failure } }]),
      QUESTIONS,
    );
    await this.answers.ask(() => this.repository.markTold(id, this.clock.now()));
  }

  private report(what: string, error: unknown, about: Readonly<Record<string, string>> = {}): void {
    const cause = describeError(error);
    const entry = JSON.stringify([what, cause]);
    if (this.logged.has(entry)) return;
    this.logged.add(entry);
    this.logger.warn(`${what}. Trying again`, { ...about, ...cause });
  }
}
