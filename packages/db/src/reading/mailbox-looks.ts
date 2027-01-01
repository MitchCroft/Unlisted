import { asJobFailure, asJobId, mustRemindersWait, type LastLook } from '@unlisted/core';
import type { JobId, MailboxLookRepository, PersonId } from '@unlisted/core';
import { eq, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { PostgresDatabase } from '../postgres.js';
import { isTime } from '../replies/reply-row.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

type NewLook = Omit<LastLook, 'lookedMyselfAt'>;

/** SQLite stores any type of value in any column, so the columns are read as they are. */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;
const STORED = {
  jobId: asStored(sqliteSchema.mailboxLook.jobId),
  startedAt: asStored(sqliteSchema.mailboxLook.startedAt),
  gotToEnd: asStored(sqliteSchema.mailboxLook.gotToEnd),
  whyNot: asStored(sqliteSchema.mailboxLook.whyNot),
  newReplies: asStored(sqliteSchema.mailboxLook.newReplies),
  unclearMail: asStored(sqliteSchema.mailboxLook.unclearMail),
  hadMore: asStored(sqliteSchema.mailboxLook.hadMore),
  lookedMyselfAt: asStored(sqliteSchema.mailboxLook.lookedMyselfAt),
};

export class SqliteMailboxLookRepository implements MailboxLookRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof sqliteSchema>) {}

  async find(personId: PersonId): Promise<LastLook | undefined> {
    const { mailboxLook: look } = sqliteSchema;
    const [row] = await this.db.select(STORED).from(look).where(eq(look.personId, personId));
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

  async lookedMyself(personId: PersonId, jobId: JobId, at: Date): Promise<boolean> {
    const { mailboxLook: look } = sqliteSchema;
    const its = eq(look.personId, personId);
    // As in `save`.
    return Promise.resolve().then(() =>
      this.db.transaction(
        (tx) => {
          const row = tx.select(STORED).from(look).where(its).get();
          if (!isWaitingFor(jobId, row)) return false;
          return tx.update(look).set({ lookedMyselfAt: at }).where(its).run().changes > 0;
        },
        { behavior: 'immediate' },
      ),
    );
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

  async lookedMyself(personId: PersonId, jobId: JobId, at: Date): Promise<boolean> {
    const { mailboxLook: look } = postgresSchema;
    const its = eq(look.personId, personId);
    return this.db.transaction(
      async (tx) => {
        // No look begins or ends until this has ended.
        const [row] = await tx.select().from(look).where(its).for('update');
        if (!isWaitingFor(jobId, row)) return false;
        await tx.update(look).set({ lookedMyselfAt: at }).where(its);
        return true;
      },
      { isolationLevel: 'read committed' },
    );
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

type StoredLook = Readonly<Record<keyof LastLook, unknown>>;

/** Goes by what `find` says of it, so that whatever is damaged there can be answered too. */
const isWaitingFor = (jobId: JobId, row: StoredLook | undefined): boolean => {
  const look = row && toLook(row);
  return look?.jobId === jobId && mustRemindersWait(look);
};

/** What cannot be read becomes what is safe: a look that failed, and nobody who looked themselves. */
function toLook(row: StoredLook): LastLook {
  const { jobId, whyNot } = row;
  return {
    jobId: asJobId(typeof jobId === 'string' ? jobId : 'damaged'),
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
