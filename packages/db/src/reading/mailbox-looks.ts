import { asJobFailure, asJobId, type LastLook } from '@unlisted/core';
import type { MailboxLookRepository, PersonId } from '@unlisted/core';
import { and, eq, isNull, not, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { PostgresDatabase } from '../postgres.js';
import { isTime } from '../replies/reply-row.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

type NewLook = Omit<LastLook, 'lookedMyselfAt'>;

/** SQLite stores any type of value in any column, so the columns are read as they are. */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;

export class SqliteMailboxLookRepository implements MailboxLookRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof sqliteSchema>) {}

  async find(personId: PersonId): Promise<LastLook | undefined> {
    const { mailboxLook: look } = sqliteSchema;
    const [row] = await this.db
      .select({
        jobId: asStored(look.jobId),
        startedAt: asStored(look.startedAt),
        gotToEnd: asStored(look.gotToEnd),
        whyNot: asStored(look.whyNot),
        newReplies: asStored(look.newReplies),
        unclearMail: asStored(look.unclearMail),
        hadMore: asStored(look.hadMore),
        lookedMyselfAt: asStored(look.lookedMyselfAt),
      })
      .from(look)
      .where(eq(look.personId, personId));
    return row === undefined ? undefined : toLook(row);
  }

  async save(personId: PersonId, look: NewLook): Promise<boolean> {
    const { mailboxLook, person } = sqliteSchema;
    // At once in this process, and no other one writes in between.
    return Promise.resolve().then(() =>
      this.db.transaction(
        (tx) => {
          const its = eq(person.id, personId);
          if (tx.select({ id: person.id }).from(person).where(its).get() === undefined)
            return false;
          const values = columnsOf(look);
          tx.insert(mailboxLook)
            .values({ personId, ...values })
            .onConflictDoUpdate({ target: mailboxLook.personId, set: values })
            .run();
          return true;
        },
        { behavior: 'immediate' },
      ),
    );
  }

  async lookedMyself(personId: PersonId, at: Date): Promise<boolean> {
    const { mailboxLook: look } = sqliteSchema;
    // Whatever is damaged there counts as a look that failed.
    const waits = and(
      eq(look.personId, personId),
      sql`${look.gotToEnd} is not 1`,
      sql`typeof(${look.lookedMyselfAt}) <> 'integer'`,
    );
    const { changes } = await this.db.update(look).set({ lookedMyselfAt: at }).where(waits);
    return changes > 0;
  }
}

export class PostgresMailboxLookRepository implements MailboxLookRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async find(personId: PersonId): Promise<LastLook | undefined> {
    const { mailboxLook: look } = postgresSchema;
    const [row] = await this.db.select().from(look).where(eq(look.personId, personId));
    return row === undefined ? undefined : toLook(row);
  }

  async save(personId: PersonId, look: NewLook): Promise<boolean> {
    const { mailboxLook, person } = postgresSchema;
    return this.db.transaction(
      async (tx) => {
        // The person stays until the end.
        const its = eq(person.id, personId);
        const people = await tx.select({ id: person.id }).from(person).where(its).for('key share');
        if (people.length === 0) return false;
        const values = columnsOf(look);
        await tx
          .insert(mailboxLook)
          .values({ personId, ...values })
          .onConflictDoUpdate({ target: mailboxLook.personId, set: values });
        return true;
      },
      { isolationLevel: 'read committed' },
    );
  }

  async lookedMyself(personId: PersonId, at: Date): Promise<boolean> {
    const { mailboxLook: look } = postgresSchema;
    const rows = await this.db
      .update(look)
      .set({ lookedMyselfAt: at })
      .where(and(eq(look.personId, personId), not(look.gotToEnd), isNull(look.lookedMyselfAt)))
      .returning({ personId: look.personId });
    return rows.length > 0;
  }
}

const columnsOf = (look: NewLook) => ({
  jobId: look.jobId,
  startedAt: look.startedAt,
  gotToEnd: look.gotToEnd,
  whyNot: look.whyNot ?? null,
  newReplies: look.newReplies,
  unclearMail: look.unclearMail,
  hadMore: look.hadMore,
  lookedMyselfAt: null,
});

/** What cannot be read becomes what is safe: a look that failed, and nobody who looked themselves. */
function toLook(row: Readonly<Record<keyof LastLook, unknown>>): LastLook {
  const { jobId, whyNot } = row;
  return {
    jobId: asJobId(typeof jobId === 'string' ? jobId : ''),
    startedAt: toTime(row.startedAt) ?? new Date(0),
    gotToEnd: isTrue(row.gotToEnd),
    whyNot: whyNot === null ? undefined : asJobFailure(whyNot),
    newReplies: toCount(row.newReplies),
    unclearMail: toCount(row.unclearMail),
    hadMore: isTrue(row.hadMore),
    lookedMyselfAt: toTime(row.lookedMyselfAt),
  };
}

/** SQLite has a number in place of a flag and of a time. */
const isTrue = (value: unknown): boolean => value === true || value === 1;
const toTime = (value: unknown): Date | undefined => {
  const time = typeof value === 'number' ? new Date(value) : value;
  return isTime(time) ? time : undefined;
};
const toCount = (value: unknown): number =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0;
