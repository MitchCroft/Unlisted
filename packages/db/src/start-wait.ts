import type { Logger, ProblemCode, Timers } from '@unlisted/core';

const LIMIT_MS = 30_000;

const STILL_WAITING: ProblemCode = 'START-24';

/** What a start can wait for without a limit, as far as it can tell, and what to look at. */
const WAITS = {
  answer:
    'an answer of Postgres. Check whether Postgres is busy or stopped, or whether a pooler or a ' +
    'proxy in between keeps the answer back',
  turn:
    'its turn, because only one start at a time may use the database. Check whether another copy of ' +
    'Unlisted is starting. If there is none, Postgres may still keep the place of an earlier one, or ' +
    'does not answer',
  upgrade:
    'the upgrade of the database, or the backup before it. With much data that is normal. Otherwise, ' +
    'check whether another program holds Postgres up',
} as const;

/**
 * Says once when a start on Postgres waits for long. The wait itself has no limit on purpose, because an
 * upgrade by another copy of the app can take long. Without the entry, the app hangs for no visible reason.
 */
export class StartWait {
  private waitsFor: keyof typeof WAITS = 'answer';
  private cancel: (() => void) | undefined;

  constructor(
    private readonly timers: Timers,
    private readonly logger: Logger | undefined,
  ) {}

  /** The time counts from here. Before that, the start waits for a connection, which has a limit. */
  begin(): void {
    this.cancel ??= this.timers.after(LIMIT_MS, () => {
      this.logger?.warn(
        'The start is not finished after 30 seconds, and goes on waiting. It waits for ' +
          `${WAITS[this.waitsFor]}. This is logged only once per start. The troubleshooting page ` +
          `says more, under ${STILL_WAITING}`,
        { problemCode: STILL_WAITING },
      );
    });
  }

  nowFor(what: keyof typeof WAITS): void {
    this.waitsFor = what;
  }

  end(): void {
    this.cancel?.();
  }
}
