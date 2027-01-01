import {
  describeError,
  problemCodeOf,
  type Logger,
  type Sessions,
  type Timers,
} from '@unlisted/core';

const DAY_MS = 24 * 60 * 60_000;

export interface SessionCleanupParts {
  readonly sessions: Pick<Sessions, 'removeEnded'>;
  readonly timers: Timers;
  readonly logger: Logger;
}

/**
 * Deletes sessions that are over, at each start and once a day. Nobody can use them any more, with or
 * without this. It keeps the table from growing, and one that began in a way that is switched off now from
 * coming back later.
 */
export class SessionCleanup {
  private stopWaiting: (() => void) | undefined;
  private running: Promise<void> | undefined;
  private isStopped = false;

  constructor(private readonly parts: SessionCleanupParts) {}

  /** Nobody waits for it, and it never fails. */
  start(): void {
    this.running = this.run();
  }

  /** Waits until nothing uses the database any more. */
  async stop(): Promise<void> {
    this.isStopped = true;
    this.stopWaiting?.();
    await this.running;
  }

  private async run(): Promise<void> {
    const { sessions, timers, logger } = this.parts;
    try {
      await sessions.removeEnded();
    } catch (error) {
      logger.error('Sessions that are over could not be deleted. The app tries again in a day', {
        problemCode: problemCodeOf(error),
        ...describeError(error),
      });
    }
    if (this.isStopped) return;
    this.stopWaiting = timers.after(DAY_MS, () => {
      this.start();
    });
  }
}
