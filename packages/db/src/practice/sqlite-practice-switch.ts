import type {
  AuditEntry,
  Clock,
  PracticeEntry,
  PracticeRound,
  PracticeState,
  PracticeSwitch,
} from '@unlisted/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  alone,
  record,
  type Database,
  type Transaction,
} from '../accounts/sqlite-account-steps.js';
import { OPEN_JOB_STATES } from '../jobs/job-row.js';
import { auditEvent, job, practiceMode, session } from '../schema/sqlite.js';
import { inGroups, signInRows, switchedOn, toState } from './practice-row.js';

export class SqlitePracticeSwitch implements PracticeSwitch {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async read(): Promise<PracticeState> {
    // As they are stored, because Drizzle would fail for a damaged time without saying more.
    const { round, since, side } = practiceMode;
    const rows = await this.db
      .select({
        round: sql<unknown>`${round}`,
        since: sql<unknown>`${since}`,
        side: sql<unknown>`${side}`,
      })
      .from(practiceMode)
      .limit(2);
    return toState(
      rows.map((row) => ({
        ...row,
        since: typeof row.since === 'number' ? new Date(row.since) : undefined,
      })),
    );
  }

  switchOn(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-on'>,
  ): ReturnType<PracticeSwitch['switchOn']> {
    // No other process can write in between, so none can start a job either.
    return alone(this.db, (tx) => {
      const any = tx
        .select({ one: sql`1` })
        .from(practiceMode)
        .limit(1)
        .all();
      if (any.length > 0) return 'on-already';
      const open = tx
        .select({ one: sql`1` })
        .from(job)
        .where(inArray(job.state, OPEN_JOB_STATES))
        .limit(1)
        .all();
      if (open.length > 0) return 'jobs-open';
      const now = this.clock.now();
      tx.insert(practiceMode).values(switchedOn(round, now)).run();
      tx.delete(session).run();
      record(tx, entry, now);
      return 'switched-on';
    });
  }

  switchOff(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-off'>,
    signIns: readonly AuditEntry[],
  ): ReturnType<PracticeSwitch['switchOff']> {
    return alone(this.db, (tx) => {
      const { changes } = tx
        .delete(practiceMode)
        .where(and(eq(practiceMode.round, round), eq(practiceMode.side, 'real')))
        .run();
      if (changes === 0) return undefined;
      tx.delete(session).run();
      const { rows, leftOut } = signInRows(signIns);
      for (const group of inGroups(rows)) {
        const known = knownIn(tx, group);
        const added = group.filter(({ id }) => !known.has(id));
        if (added.length > 0) tx.insert(auditEvent).values(added).run();
      }
      record(tx, entry, this.clock.now());
      return { leftOut };
    });
  }
}

/** Asked first, because a trigger refuses every entry whose id is taken, also with `on conflict do nothing`. */
const knownIn = (
  tx: Transaction,
  rows: readonly { readonly id: string }[],
): ReadonlySet<string> => {
  const ids = rows.map(({ id }) => id);
  const found = tx
    .select({ id: auditEvent.id })
    .from(auditEvent)
    .where(inArray(auditEvent.id, ids));
  return new Set(found.all().map(({ id }) => id));
};
