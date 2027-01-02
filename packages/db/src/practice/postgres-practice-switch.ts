import type {
  AuditEntry,
  Clock,
  PracticeEntry,
  PracticeRound,
  PracticeState,
  PracticeSwitch,
} from '@unlisted/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { inTurn, record, type Transaction } from '../accounts/postgres-account-steps.js';
import { OPEN_JOB_STATES } from '../jobs/job-row.js';
import type { PostgresDatabase } from '../postgres.js';
import { auditEvent, job, practiceMode, session } from '../schema/postgres.js';
import { inGroups, signInRows, switchedOn, toState } from './practice-row.js';

/**
 * Both steps are `inTurn` with the changes of accounts. Some of those hold sessions and then want jobs, as
 * `switchOn` does in the other order, so the two could wait for each other for ever.
 */
export class PostgresPracticeSwitch implements PracticeSwitch {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  async read(): Promise<PracticeState> {
    return toState(await this.db.select().from(practiceMode).limit(2));
  }

  switchOn(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-on'>,
  ): ReturnType<PracticeSwitch['switchOn']> {
    return inTurn(this.db, async (tx) => {
      // A claim that has begun is finished first, and then its job is found below. Any other one waits for
      // this step, and then finds the row. Whatever it has looked at before, no job was waiting by then.
      await tx.execute(sql`lock table ${job} in share row exclusive mode`);
      const any = await tx
        .select({ one: sql`1` })
        .from(practiceMode)
        .limit(1);
      if (any.length > 0) return 'on-already';
      const open = await tx
        .select({ one: sql`1` })
        .from(job)
        .where(inArray(job.state, OPEN_JOB_STATES))
        .limit(1);
      if (open.length > 0) return 'jobs-open';
      const now = this.clock.now();
      await tx.insert(practiceMode).values(switchedOn(round, now));
      await endEverySession(tx);
      await record(tx, entry, now);
      return 'switched-on';
    });
  }

  switchOff(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-off'>,
    signIns: readonly AuditEntry[],
  ): ReturnType<PracticeSwitch['switchOff']> {
    return inTurn(this.db, async (tx) => {
      const ended = await tx
        .delete(practiceMode)
        .where(and(eq(practiceMode.round, round), eq(practiceMode.side, 'real')))
        .returning({ since: practiceMode.since });
      const [row] = ended;
      if (row === undefined) return undefined;
      await endEverySession(tx);
      const now = this.clock.now();
      const { rows, leftOut } = signInRows(signIns, { since: row.since, now });
      for (const group of inGroups(rows)) {
        await tx
          .insert(auditEvent)
          .values([...group])
          .onConflictDoNothing();
      }
      await record(tx, entry, now);
      return { leftOut };
    });
  }
}

/** A sign-in that has begun is finished first, and ends too. Deleting alone would not see its session. */
async function endEverySession(tx: Transaction): Promise<void> {
  await tx.execute(sql`lock table ${session} in share row exclusive mode`);
  await tx.delete(session);
}
