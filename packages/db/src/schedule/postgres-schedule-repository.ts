import {
  asHowOften,
  type HowOften,
  type PersonId,
  type Round,
  type ScheduledPerson,
  type ScheduleRepository,
} from '@unlisted/core';
import { and, asc, eq, getTableColumns, inArray } from 'drizzle-orm';
import { queued } from '../jobs/job-row.js';
import { SET_UP } from '../people/person-row.js';
import type { PostgresDatabase } from '../postgres.js';
import { COMMITTED } from '../requests/postgres-request-repository.js';
import * as schema from '../schema/postgres.js';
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

const { personId: _, ...ROUND } = getTableColumns(schedule);

export class PostgresScheduleRepository implements ScheduleRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async howOften(): Promise<HowOften> {
    const [row] = await this.db
      .select({ howOften: appSetting.howOften })
      .from(appSetting)
      .where(eq(appSetting.id, THE_APP));
    return asHowOften(row?.howOften);
  }

  async hasOpenStep(): Promise<boolean> {
    const its = and(eq(job.origin, 'schedule'), inArray(job.state, [...OPEN]));
    return (await this.db.select({ id: job.id }).from(job).where(its).limit(1)).length > 0;
  }

  async list(): Promise<readonly ScheduledPerson[]> {
    const rows = await this.db
      .select({
        ...{ id: person.id, owner: person.ownerAccountId, ...ROUND },
        ...{ stepKind: job.kind, stepState: job.state, stepFailure: job.failure, openJobs },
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
    try {
      await this.db.transaction(async (tx) => {
        // One change of a round after another. The person stays until the end.
        const its = eq(person.id, personId);
        const people = await tx
          .select({ id: person.id })
          .from(person)
          .where(its)
          .for('no key update');
        if (people.length === 0) throw new NotSaved();
        const mine = eq(schedule.personId, personId);
        const [now] = await tx.select(ROUND).from(schedule).where(mine);
        if ((now && toStored(now))?.version !== basedOn) throw new NotSaved();
        if (added !== undefined) {
          const theirs = and(eq(job.personId, personId), inArray(job.state, [...OPEN]));
          const open = await tx.select({ id: job.id }).from(job).where(theirs).limit(1);
          if (open.length > 0) throw new NotSaved();
          const row = queued({ ...added, personId, arguments: {}, origin: 'schedule' });
          // The index refuses a second one of the schedule, and waits for another process that adds one.
          const rows = await tx
            .insert(job)
            .values(row)
            .onConflictDoNothing()
            .returning({ id: job.id });
          if (rows.length === 0) throw new NotSaved();
        }
        const values = columnsOf(personId, round, (basedOn ?? 0) + 1);
        await tx
          .insert(schedule)
          .values(values)
          .onConflictDoUpdate({ target: schedule.personId, set: values });
      }, COMMITTED);
      return true;
    } catch (error) {
      if (error instanceof NotSaved) return false;
      throw error;
    }
  }
}
