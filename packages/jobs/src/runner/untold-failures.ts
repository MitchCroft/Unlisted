import type { Clock, Events, JobId, JobRepository, Logger, UntoldJob } from '@unlisted/core';
import type { AnswerLimit } from './answer-limit.js';
import { describeError } from './describe-error.js';

/** Who is near the person, whose they are, what each of them may do, and the message. */
const QUESTIONS = 4;

/** With SQLite each one keeps the whole app waiting for some milliseconds. */
const AT_MOST_IN_A_ROUND = 100;

/**
 * Raises `job_failed` for every failed job, however it ended and whichever process ended it. The database
 * remembers for which jobs that is still to do, so a crash or an outage in between loses none. It has only
 * one message for each job, so two processes can do this at the same moment, and it can be done again after
 * an answer was lost (docs/architecture/decisions/0023-why-a-job-failed.md).
 */
export class UntoldFailures {
  /** The causes that are in the log since it last worked. */
  private readonly logged = new Set<string>();
  /**
   * The jobs for which it did not work, the one tried longest ago in front. They come after all others, so
   * that they never fill every round.
   */
  private readonly wentWrong = new Set<JobId>();

  constructor(
    private readonly repository: Pick<JobRepository, 'listUntold' | 'markTold'>,
    private readonly events: Pick<Events, 'raise'>,
    private readonly clock: Clock,
    private readonly logger: Logger,
    /** One of its own, so that it never takes a call that a running job needs for its signs of life. */
    private readonly answers: AnswerLimit,
  ) {}

  /** Never fails. What did not work, or was too much for one round, is still to do the next time. */
  async tell(mayGoOn: () => boolean): Promise<void> {
    try {
      const untold = await this.answers.ask(() => this.repository.listUntold());
      for (const job of this.inTurn(untold).slice(0, AT_MOST_IN_A_ROUND)) {
        if (!mayGoOn()) return;
        this.wentWrong.delete(job.id);
        try {
          await this.tellOf(job);
        } catch (error) {
          // It may be about this one alone, so the others are told all the same.
          this.wentWrong.add(job.id);
          this.report('Nobody could be told yet that a job failed', error, { jobId: job.id });
        }
      }
      if (this.wentWrong.size === 0) this.logged.clear();
    } catch (error) {
      this.report('The app could not look for failed jobs of which nobody was told yet', error);
    }
  }

  private inTurn(untold: readonly UntoldJob[]): readonly UntoldJob[] {
    const jobs = new Map(untold.map((job) => [job.id, job]));
    // Another process has told people of these, or they were deleted with their person.
    for (const id of this.wentWrong) if (!jobs.has(id)) this.wentWrong.delete(id);
    const again = [...this.wentWrong].flatMap((id) => jobs.get(id) ?? []);
    return [...untold.filter(({ id }) => !this.wentWrong.has(id)), ...again];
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
