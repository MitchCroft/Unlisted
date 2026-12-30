import { asPersonId, type JobHandler, type PersonId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { isNull, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from './jobs/index.js';
import { ann, ben, runnerOn, seedPeople, waitingJob } from './jobs/test-support.js';
import type { SqliteAppDatabase } from './open-database.js';
import { createPersonRepository } from './people/index.js';
import { testDatabases } from './requests/test-support.js';

/** Stands in for personal data. SQLite stores any text in any column. */
const MARKER = 'mk5f1c';

type Work = (database: SqliteAppDatabase, personId: PersonId) => Promise<unknown>;

const readAccounts: Work = async ({ db, schema }) => db.select().from(schema.account);
const readPerson: Work = (database, personId) => createPersonRepository(database).find(personId);

/** Runs a job of each person on a damaged database, and gives what the log says. */
async function logOf(database: SqliteAppDatabase, damage: SQL, work: Work) {
  const logger = new RecordingLogger();
  const queue = createJobRepository(database);
  await seedPeople(database);
  const people = [ann, ben];
  for (const person of people) await queue.add(waitingJob(person, person));
  const run = damage as Parameters<typeof database.db.run>[0];
  if ((database.dialect as string) === 'sqlite') database.db.run(run);
  else
    await (database.db as unknown as { execute: (run: SQL) => Promise<unknown> }).execute(damage);
  const handler: JobHandler = {
    run: async ({ personId }) => {
      await work(database, personId);
      return { outcome: 'done' };
    },
  };
  const runner = runnerOn(database, handler, { pollEveryMs: 2 }, logger);
  runner.start();
  try {
    // Not with the queue, which cannot read a job whose record is damaged.
    const { job } = database.schema;
    const open = () => database.db.select({ id: job.id }).from(job).where(isNull(job.finishedAt));
    await expect.poll(open).toEqual([]);
  } finally {
    await runner.stop();
    await database.close();
  }
  expect(logger.contains(MARKER)).toBe(false);
  return logger.entries.map(({ message, fields }) => ({ message, ...fields }));
}

const failed = { message: 'A job failed', kind: 'prepare', code: 'UNREADABLE_VALUE' };
const DATABASES = new Map(testDatabases());
const open = (name: string): Promise<SqliteAppDatabase> => {
  const database = DATABASES.get(name)?.();
  if (database === undefined) throw new Error('No such database');
  return database;
};

describe('[logging] a damaged value that a job reads', () => {
  it('is in the log once, with its table and column, and never the value', async () => {
    const damage = sql`update account set created_at = ${MARKER}`;
    const entries = await logOf(await open('SQLite'), damage, readAccounts);
    const entry = { ...failed, error: 'SqliteQueryError', column: 'account.created_at' };
    expect(entries).toEqual([
      { ...entry, jobId: ann },
      { ...entry, jobId: ben },
    ]);
  });

  it.each(['SQLite', 'Postgres'])(
    'is named also when the app finds it, and not the database: %s',
    async (name) => {
      const list = JSON.stringify({ [MARKER]: MARKER });
      const damage = sql`update person
        set full_name = 'Ann', email = 'ann@example.org', jurisdiction = 'uk', other_emails = ${list}
        where id = ${ann}`;
      expect(await logOf(await open(name), damage, readPerson)).toEqual([
        { ...failed, error: 'UnreadablePersonError', column: 'person.other_emails', jobId: ann },
      ]);
    },
  );

  it('is named when it is in the record of the job itself', async () => {
    const damage = sql`update job set created_at = ${MARKER} where id = ${ben}`;
    const [entry, ...others] = await logOf(await open('SQLite'), damage, readPerson);
    expect(others).toEqual([]);
    expect(entry).toMatchObject({
      jobId: ben,
      error: 'SqliteQueryError',
      code: 'UNREADABLE_VALUE',
      column: 'job.created_at',
    });
  });

  it('leaves out the names that come from the text of an error', async () => {
    const add: Work = async ({ db, schema }, personId) => {
      const [row] = await db
        .select()
        .from(schema.person)
        .where(sql`id = ${personId}`);
      if (row === undefined) throw new Error('Expected a person');
      await db.insert(schema.person).values({ ...row, id: asPersonId(ann) });
    };
    const nothing = sql`update person set city = ${MARKER}`;
    const entry = { ...failed, error: 'SqliteQueryError', code: 'SQLITE_CONSTRAINT_PRIMARYKEY' };
    expect(await logOf(await open('SQLite'), nothing, add)).toEqual([
      { ...entry, jobId: ann },
      { ...entry, jobId: ben },
    ]);
  });
});
