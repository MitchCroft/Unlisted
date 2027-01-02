import {
  asHowOften,
  type HowOften,
  type PersonId,
  type Round,
  type ScheduledPerson,
  type ScheduleRepository,
} from '@unlisted/core';
import { and, asc, eq, inArray, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { queued } from '../jobs/job-row.js';
import { SET_UP } from '../people/person-row.js';
import * as schema from '../schema/sqlite.js';
import {
  columnsOf,
  NotSaved,
  OPEN,
  openJobs,
  THE_APP,
  toScheduled,
  toStored,
} from './schedule-row.js';

const { appSetting, job, person, personSchedule: schedule } = schema;

/** SQLite stores any type of value in any column, so the columns are read as they are. */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;
const ROUND = {
  ...{ minute: asStored(schedule.minute), begunOn: asStored(schedule.begunOn) },
  begunThatDay: asStored(schedule.begunThatDay),
  wroteNewOn: asStored(schedule.wroteNewOn),
  ...{ jobId: asStored(schedule.jobId), behindSince: asStored(schedule.behindSince) },
  version: asStored(schedule.version),
};

export class SqliteScheduleRepository implements ScheduleRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof schema>) {}

  async howOften(): Promise<HowOften> {
    const [row] = await this.db
      .select({ howOften: asStored(appSetting.howOften) })
      .from(appSetting)
      .where(eq(appSetting.id, THE_APP));
    return asHowOften(row?.howOften);
  }

  async hasOpenStep(): Promise<boolean> {
    const its = and(eq(job.origin, 'schedule'), inArray(job.state, [...OPEN]));
    return (
      (
        await this.db
          .select({ found: sql`1` })
          .from(job)
          .where(its)
          .limit(1)
      ).length > 0
    );
  }

  async list(): Promise<readonly ScheduledPerson[]> {
    const rows = await this.db
      .select({
        ...{ id: asStored(person.id), owner: asStored(person.ownerAccountId) },
        ...ROUND,
        ...{ stepKind: asStored(job.kind), stepState: asStored(job.state) },
        stepFailure: asStored(job.failure),
        openJobs,
      })
      .from(person)
      .leftJoin(schedule, eq(schedule.personId, person.id))
      .leftJoin(job, and(eq(job.id, schedule.jobId), eq(job.personId, person.id)))
      .where(eq(person.status, SET_UP))
      .orderBy(asc(person.id));
    return rows.flatMap((row) => toScheduled(row) ?? []);
  }

  async save(
    personId: PersonId,
    basedOn: number | undefined,
    round: Round,
    added?: Parameters<ScheduleRepository['save']>[3],
  ): Promise<boolean> {
    // At once in this process, and no other one writes in between.
    return Promise.resolve().then(() => {
      try {
        this.db.transaction(
          (tx) => {
            const its = eq(person.id, personId);
            if (tx.select({ id: person.id }).from(person).where(its).get() === undefined) {
              throw new NotSaved();
            }
            if (added !== undefined) {
              const theirs = and(eq(job.personId, personId), inArray(job.state, [...OPEN]));
              if (
                tx
                  .select({ found: sql`1` })
                  .from(job)
                  .where(theirs)
                  .limit(1)
                  .get()
              ) {
                throw new NotSaved();
              }
              const row = queued({ ...added, personId, arguments: {}, origin: 'schedule' });
              // The index refuses a second one of the schedule.
              if (tx.insert(job).values(row).onConflictDoNothing().run().changes === 0) {
                throw new NotSaved();
              }
            }
            const mine = eq(schedule.personId, personId);
            const now = tx.select(ROUND).from(schedule).where(mine).get();
            if ((now && toStored(now))?.version !== basedOn) throw new NotSaved();
            const values = columnsOf(personId, round, (basedOn ?? 0) + 1);
            tx.insert(schedule)
              .values(values)
              .onConflictDoUpdate({ target: schedule.personId, set: values })
              .run();
          },
          { behavior: 'immediate' },
        );
        return true;
      } catch (error) {
        if (error instanceof NotSaved) return false;
        throw error;
      }
    });
  }
}
