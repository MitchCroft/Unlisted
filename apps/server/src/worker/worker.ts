import {
  describeError,
  folderProblemCode,
  PersonFolderError,
  type Logger,
  type NewPersonFolders,
  type PastedAnswers,
  type PersonFolders,
  type UpToDate,
} from '@unlisted/core';
import type { JobRunner, Scheduler } from '@unlisted/jobs';

export interface WorkerParts {
  readonly folders: Pick<PersonFolders, 'setUp'>;
  readonly newFolders: Pick<NewPersonFolders, 'makeMissing'>;
  readonly pastedAnswers: Pick<PastedAnswers, 'removeLeft'>;
  /** Its handlers and its queue are the guarded ones (`RecordCheck.guard`). */
  readonly runner: Pick<JobRunner, 'start' | 'stop'>;
  /** Asks for the jobs of the daily rounds. */
  readonly scheduler: Pick<Scheduler, 'start' | 'stop'>;
  /** The one that the handlers use. Alone it does what they could not. */
  readonly upToDate: Pick<UpToDate, 'start' | 'stop'>;
  readonly logger: Logger;
}

/**
 * Runs the jobs, in the process of the server and on its main thread: a job ends together with the thread
 * that started it. Call `setUp` once the database is open, and then `start`.
 */
export class Worker {
  private isReady = false;

  constructor(private readonly parts: WorkerParts) {}

  /**
   * What has to be there before the first job. Without the folders of the people no job starts, because it
   * would take everybody for new and write to every company again. The server goes on without jobs then.
   *
   * Throws only the errors of the database.
   */
  async setUp(): Promise<void> {
    const { folders, logger, newFolders, pastedAnswers } = this.parts;
    await pastedAnswers.removeLeft();
    try {
      await folders.setUp();
    } catch (error) {
      if (!(error instanceof PersonFolderError)) throw error;
      const problemCode = folderProblemCode(error);
      logger.error(
        'No job can start, because the folders of the people cannot be used. So no letters are ' +
          'written. Everything else works. Start the app again once that is solved. The ' +
          `troubleshooting page says more, under ${problemCode}`,
        { ...describeError(error), reason: error.message, problemCode },
      );
      return;
    }
    await newFolders.makeMissing();
    this.isReady = true;
  }

  /** Whether jobs can start. When `setUp` found something wrong, that stays so until the next start of the app. */
  get hasSetUp(): boolean {
    return this.isReady;
  }

  /** Starts no job unless `setUp` has found all that it needs. */
  start(): void {
    if (!this.isReady) return;
    this.parts.upToDate.start();
    this.parts.runner.start();
    this.parts.scheduler.start();
  }

  /**
   * Starts no more jobs, tells the running ones to stop, and waits for them, for 6.5 seconds at most. False
   * when one has not ended by then. It ends together with the process, so end that soon.
   */
  async stop(): Promise<boolean> {
    const { runner, scheduler, upToDate } = this.parts;
    const [allEnded] = await Promise.all([runner.stop(), upToDate.stop(), scheduler.stop()]);
    return allEnded;
  }
}
