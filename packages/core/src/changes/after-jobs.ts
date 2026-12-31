import type { Happened } from '../events/raise-events.js';
import type { PersonId } from '../ids.js';
import type {
  JobHandler,
  JobHandlers,
  JobHold,
  JobResult,
  StopSignal,
} from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import type { RequestRepository, StoredRequests } from '../ports/request-repository.js';
import type { Timers } from '../ports/timers.js';
import { NOT_UP_TO_DATE, type UpToDate } from './up-to-date.js';

export interface AfterJobsParts {
  readonly upToDate: UpToDate;
  readonly repository: Pick<RequestRepository, 'load'>;
  readonly timers: Timers;
}

/** The database did not answer. What was asked may still be done. The log shows the class name. */
export class NoAnswerInTimeError extends Error {
  constructor() {
    super('The database did not answer in time');
  }
}

/** The person is held for this long at most, so that a job is never taken for one that hangs. */
const WITHIN_MS = 10_000;
/** The app waits 6.5 seconds for its jobs when it stops. One that is not done by then counts as cut off. */
const WITHIN_MS_WHEN_STOPPED = 2_000;

/**
 * Brings the stored list of requests up to date after each job, also after one that failed, and tells the
 * person what the job did. It does this once, while the job still holds the person. Nothing here changes how
 * a job ends: what did not work is done by the next look of `UpToDate`.
 */
export class AfterJobs {
  constructor(private readonly parts: AfterJobsParts) {}

  /** The same handlers with this around them. `RecordCheck.guard` goes around these. */
  around(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        { run: (job, hold) => this.run(handler, job, hold) } satisfies JobHandler,
      ]),
    );
  }

  private async run(handler: JobHandler, job: Job, hold: JobHold): Promise<JobResult> {
    const { upToDate } = this.parts;
    const { personId } = job;
    try {
      await this.within(hold.stop, () => this.catchUp(personId));
    } catch (error) {
      upToDate.report(
        'A job did not start, because the app could not first save what the job before it did',
        error,
        personId,
      );
      return { outcome: 'failed', failure: 'not-started' };
    }
    let result: JobResult | undefined;
    try {
      result = withReason(await handler.run(job, hold));
      return result;
    } finally {
      upToDate.note(job, { ...result, happened: happenedIn(result) });
      try {
        await this.within(hold.stop, async () => {
          await upToDate.bringUpToDate(personId);
          await upToDate.tellNews(personId);
        });
      } catch (error) {
        upToDate.report(NOT_UP_TO_DATE, error, personId);
      }
    }
  }

  /**
   * What is new after the job is told by comparing with what is stored. So that has to be as the last job
   * left it, or it would be told as the work of this one. For somebody of whom nothing is known yet, the
   * first read is before their first job, so what that one does is news.
   */
  private async catchUp(personId: PersonId): Promise<void> {
    const { repository, upToDate } = this.parts;
    const stored = await repository.load(personId);
    if (stored === undefined) return;
    if (upToDate.hasUnfinished(personId) || !isAsJobBegan(stored)) {
      // When the record is the problem, the log says so. The job may go on: `RecordCheck` has let it.
      await upToDate.bringUpToDate(personId);
    }
  }

  /** What takes longer goes on, and does no harm: the database keeps two changes at once apart. */
  private async within(stop: StopSignal, work: () => Promise<void>): Promise<void> {
    const { timers } = this.parts;
    let end: () => void = () => undefined;
    const timeUp = new Promise<never>((_resolve, reject) => {
      const endAfter = (milliseconds: number): (() => void) =>
        timers.after(milliseconds, () => {
          reject(new NoAnswerInTimeError());
        });
      const cancels = [endAfter(stop.aborted ? WITHIN_MS_WHEN_STOPPED : WITHIN_MS)];
      const hurry = (): void => {
        cancels.push(endAfter(WITHIN_MS_WHEN_STOPPED));
      };
      stop.addEventListener('abort', hurry, { once: true });
      end = () => {
        stop.removeEventListener('abort', hurry);
        for (const cancel of cancels) cancel();
      };
    });
    try {
      await Promise.race([work(), timeUp]);
    } finally {
      end();
    }
  }
}

/** Whether the stored requests are whole, and were read from the record that this job began with. */
function isAsJobBegan({ damaged, mark, readAt, readFrom }: StoredRequests): boolean {
  const { record, requests, waiting } = damaged;
  const isWhole = record.length + requests.length + waiting.length === 0;
  return readAt !== undefined && isWhole && mark.kind === 'job' && mark.before === readFrom;
}

/**
 * Only a refused password means that the mailbox has to be connected again. After a lost connection, or
 * when the server refuses a letter, the same password works the next time.
 */
const isPasswordRefused = (result: JobResult | undefined): boolean =>
  result?.stopped === 'wrong-password';

const withReason = (result: JobResult): JobResult =>
  isPasswordRefused(result) && result.outcome === 'failed'
    ? { failure: 'wrong-password', ...result }
    : result;

const happenedIn = (result: JobResult | undefined): readonly Happened[] => [
  ...(result?.happened ?? []),
  ...(isPasswordRefused(result) ? [{ kind: 'credentials_failed', payload: {} } as const] : []),
];
