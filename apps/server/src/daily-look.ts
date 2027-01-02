import {
  describeError,
  problemCodeOf,
  type AuditRepository,
  type Links,
  type Logger,
  type ReplyKeeper,
  type Sessions,
  type Timers,
} from '@unlisted/core';

const DAY_MS = 24 * 60 * 60_000;

/** Something that deletes what is over. */
export interface CleanUp {
  /** What it deletes, as the log names it when that fails. */
  readonly what: string;
  /** Safe to call at any time, also when another process does the same. */
  readonly remove: () => Promise<unknown>;
}

/** Something that looks at how things are, and changes nothing. */
export interface Look {
  /** What it looks at, as the log names it when that fails. */
  readonly what: string;
  readonly look: () => Promise<unknown>;
}

export interface DailyLookParts {
  readonly cleanUps: readonly CleanUp[];
  readonly looks?: readonly Look[];
  readonly timers: Timers;
  readonly logger: Logger;
}

/**
 * Runs the clean-ups and the looks at each start and once a day. None of them waits for another, and nobody waits for
 * them: one that fails is in the log, and is tried again the next day.
 */
export class DailyLook {
  private stopWaiting: (() => void) | undefined;
  private isStopped = false;

  constructor(private readonly parts: DailyLookParts) {}

  start(): void {
    if (this.isStopped) return;
    // Before anything runs, so that one that never ends does not keep the next day from coming.
    this.stopWaiting = this.parts.timers.after(DAY_MS, () => {
      this.start();
    });
    const { cleanUps, looks = [] } = this.parts;
    for (const { what, remove } of cleanUps) void this.run(`${what} could not be deleted`, remove);
    for (const { what, look } of looks) void this.run(`${what} could not be looked at`, look);
  }

  /**
   * Starts nothing more. What runs at the moment may find the database closed. Each clean-up deletes in one
   * step, so nothing is left half done, and the next start does it again. On Postgres, one that hangs still
   * holds up the closing of the database, until its time limit.
   */
  stop(): void {
    this.isStopped = true;
    this.stopWaiting?.();
  }

  /** Never fails. */
  private async run(whatFailed: string, work: () => Promise<unknown>): Promise<void> {
    const { logger } = this.parts;
    try {
      await work();
    } catch (error) {
      if (this.isStopped) {
        logger.info(
          `${whatFailed}, because the app stopped. The next start tries again`,
          describeError(error),
        );
        return;
      }
      logger.error(`${whatFailed}. The app tries again in a day`, {
        problemCode: problemCodeOf(error),
        ...describeError(error),
      });
    }
  }
}

export interface WhatIsOver {
  readonly sessions: Pick<Sessions, 'removeEnded'>;
  readonly links: Pick<Links, 'removeOver'>;
  readonly replies: Pick<ReplyKeeper, 'removeOld'>;
  readonly audit: Pick<AuditRepository, 'removeOlderThan'>;
  /** `AppConfig.auditKeptForDays` */
  readonly auditKeptForDays: number | undefined;
  readonly logger: Logger;
}

/** Everything that goes by itself when its time is over. */
export function cleanUpsFor(parts: WhatIsOver): readonly CleanUp[] {
  const { sessions, links, replies, audit, auditKeptForDays, logger } = parts;
  return [
    // Nobody can use them any more, with or without this. It keeps the table from growing, and one that
    // began in a way that is switched off now from coming back later.
    { what: 'Sessions that are over', remove: () => sessions.removeEnded() },
    // Nobody can use them any more either. They stay for a week so that an admin sees that they ran out.
    { what: 'Links that are over', remove: () => links.removeOver() },
    // It writes its own failures into the log.
    { what: 'The texts of old replies', remove: () => replies.removeOld() },
    // Without a limit, nothing may even ask (decision 0015).
    ...(auditKeptForDays === undefined
      ? []
      : [
          {
            what: 'Old entries of the audit trail',
            remove: async () => {
              const entries = await audit.removeOlderThan(auditKeptForDays);
              if (entries === 0) return;
              logger.info(
                'Removed entries of the audit trail that were older than AUDIT_KEPT_FOR_DAYS',
                { entries },
              );
            },
          },
        ]),
  ];
}
