import { asAccountId, asJobId, asPersonId, mustRemindersWait } from '@unlisted/core';
import type { AccountId, LastLook, MailboxLookRepository, PersonId } from '@unlisted/core';
import { FakeMailboxLookRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PostgresDatabase } from '../postgres.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { createMailboxLookRepository } from './index.js';

const owner = asAccountId('account-owner');
const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const nobody = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');
const PEOPLE: readonly (readonly [PersonId, AccountId])[] = [
  [ann, owner],
  [ben, owner],
];
const START = new Date('2026-12-31T12:00:00.123Z');
const LATER = new Date('2026-12-31T13:00:00.456Z');

type NewLook = Omit<LastLook, 'lookedMyselfAt'>;
const look = (more: Partial<NewLook> = {}): NewLook => ({
  jobId: asJobId('job-1'),
  startedAt: START,
  gotToEnd: true,
  whyNot: undefined,
  newReplies: 3,
  unclearMail: 2,
  hadMore: true,
  ...more,
});
const FAILED = look({ gotToEnd: false, whyNot: 'wrong-password', newReplies: 0, unclearMail: 0 });
const notMyself = { lookedMyselfAt: undefined };

interface Harness {
  readonly repository: MailboxLookRepository;
  readonly removePerson: (personId: PersonId) => Promise<void>;
  readonly close: () => Promise<void>;
}
const databases = testDatabases();
const harnesses: readonly (readonly [string, () => Promise<Harness>])[] = [
  [
    'FakeMailboxLookRepository',
    () => {
      const repository = new FakeMailboxLookRepository(PEOPLE.map(([id]) => id));
      return Promise.resolve({
        repository,
        removePerson: (personId) => {
          repository.deletePerson(personId);
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      });
    },
  ],
  ...databases.map(
    ([name, open]) =>
      [
        name,
        async () => {
          const database = await open();
          await seedPeople(database, PEOPLE);
          const { db, schema, close } = database;
          return {
            repository: createMailboxLookRepository(database),
            removePerson: async (personId: PersonId) => {
              await db.delete(schema.person).where(eq(schema.person.id, personId));
            },
            close,
          };
        },
      ] as const,
  ),
];

describe.each(harnesses)('[contract-tests] MailboxLookRepository: %s', (_name, create) => {
  let harness: Harness;
  let repository: MailboxLookRepository;
  beforeEach(async () => {
    harness = await create();
    ({ repository } = harness);
  });
  afterEach(() => harness.close());

  it('[replies] has the last look of each person, and of nobody else', async () => {
    expect(await repository.find(ann)).toBeUndefined();
    expect(await repository.save(ann, look())).toBe(true);
    expect(await repository.find(ann)).toStrictEqual({ ...look(), ...notMyself });
    expect(await repository.find(ben)).toBeUndefined();
    const second = look({ ...FAILED, jobId: asJobId('job-2'), startedAt: LATER, hadMore: false });
    await repository.save(ann, second);
    expect(await repository.find(ann)).toStrictEqual({ ...second, ...notMyself });
  });

  it('[replies] keeps that the owner looked themselves until the next look', async () => {
    await repository.save(ann, FAILED);
    await repository.save(ben, FAILED);
    expect(await repository.lookedMyself(ann, FAILED.jobId, LATER)).toBe(true);
    expect(await repository.find(ann)).toStrictEqual({ ...FAILED, lookedMyselfAt: LATER });
    expect(await repository.find(ben)).toStrictEqual({ ...FAILED, ...notMyself });
    // It is not said twice.
    expect(await repository.lookedMyself(ann, FAILED.jobId, START)).toBe(false);
    expect((await repository.find(ann))?.lookedMyselfAt).toEqual(LATER);
    await repository.save(ann, FAILED);
    expect((await repository.find(ann))?.lookedMyselfAt).toBeUndefined();
  });

  it('[replies] notes that only for the look that the owner saw', async () => {
    const newer = asJobId('job-2');
    await repository.save(ann, FAILED);
    expect(await repository.lookedMyself(ann, newer, LATER)).toBe(false);
    await repository.save(ann, { ...FAILED, jobId: newer });
    expect(await repository.lookedMyself(ann, FAILED.jobId, LATER)).toBe(false);
    expect((await repository.find(ann))?.lookedMyselfAt).toBeUndefined();
    expect(await repository.lookedMyself(ann, newer, LATER)).toBe(true);
    expect((await repository.find(ann))?.lookedMyselfAt).toEqual(LATER);
  });

  it('[replies] notes nothing when no look failed', async () => {
    expect(await repository.lookedMyself(ann, FAILED.jobId, LATER)).toBe(false);
    expect(await repository.find(ann)).toBeUndefined();
    await repository.save(ann, look());
    expect(await repository.lookedMyself(ann, FAILED.jobId, LATER)).toBe(false);
    expect((await repository.find(ann))?.lookedMyselfAt).toBeUndefined();
  });

  it('[isolation-rule-1] needs a person who is there, and goes with them', async () => {
    expect(await repository.save(nobody, look())).toBe(false);
    expect(await repository.find(nobody)).toBeUndefined();
    await repository.save(ann, FAILED);
    await repository.save(ben, FAILED);
    await harness.removePerson(ann);
    expect(await repository.find(ann)).toBeUndefined();
    expect(await repository.lookedMyself(ann, FAILED.jobId, LATER)).toBe(false);
    expect(await repository.save(ann, look())).toBe(false);
    expect(await repository.find(ben)).toBeDefined();
  });
});

const MARKER = `'marker-of-something-personal'`;
const DAMAGE: Readonly<Record<string, readonly string[]>> = {
  SQLite: [
    ...['got_to_end = 2', `got_to_end = ${MARKER}`, `why_not = ${MARKER}`, "why_not = x'00'"],
    `job_id = x'00', started_at = ${MARKER}, new_replies = ${MARKER}, unclear_mail = -5`,
    // The last one is a number, and no time that there is.
    ...[`looked_myself_at = ${MARKER}`, 'looked_myself_at = 9000000000000000'],
  ],
  Postgres: [
    ...[`why_not = ${MARKER}`, "started_at = 'infinity', new_replies = -1"],
    "looked_myself_at = 'infinity'",
  ],
};

describe.each(databases)('[replies] a look that is damaged in %s', (name, open) => {
  it.each(DAMAGE[name] ?? [])('makes reminders wait, with %s', async (damage) => {
    const database = await open();
    try {
      await seedPeople(database, PEOPLE);
      const repository = createMailboxLookRepository(database);
      await repository.save(ann, FAILED);
      const statement = sql.raw(`update mailbox_look set ${damage}`);
      if (name === 'SQLite') database.db.run(statement);
      else await (database.db as unknown as PostgresDatabase).execute(statement);

      const found = await repository.find(ann);
      expect(mustRemindersWait(found)).toBe(true);
      expect(JSON.stringify(found)).not.toContain('marker');
      expect(await repository.lookedMyself(ann, found?.jobId ?? FAILED.jobId, LATER)).toBe(true);
      expect(mustRemindersWait(await repository.find(ann))).toBe(false);
      await repository.save(ann, look());
      expect(await repository.find(ann)).toStrictEqual({ ...look(), ...notMyself });
    } finally {
      await database.close();
    }
  });
});
