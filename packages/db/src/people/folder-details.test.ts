import { asAccountId } from '@unlisted/core';
import type { FolderDetails } from '@unlisted/core';
import { FakeFolderDetails } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  START,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  sharedPostgres,
} from '../test-support.js';
import { createFolderDetails, createPersonRepository } from './index.js';
import { ann, ben, consentBy, newPerson } from './person-repository-contract.js';

/** Which details a person's folder has, and that no version of the details is ever used twice. */

type TestDatabase = Awaited<ReturnType<typeof openTestSqlite>>;

const owner = asAccountId('account-owner');
const emptyPostgres = sharedPostgres();
/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;
const DATABASES = [
  ['SQLite', openTestSqlite],
  ['Postgres', openTestPostgres],
] as const;

async function withPeople(
  open: typeof openTestSqlite,
  run: (database: TestDatabase, details: FolderDetails) => Promise<void>,
): Promise<void> {
  const database = await open();
  try {
    await database.db.insert(database.schema.account).values(seedAccounts([owner]));
    const repository = createPersonRepository(database);
    await repository.add(newPerson(ann, { consent: consentBy(owner) }));
    await repository.add(newPerson(ben));
    await run(database, createFolderDetails(database));
  } finally {
    await database.close();
  }
}

const notes = async (details: FolderDetails): Promise<void> => {
  const both = (): Promise<unknown> =>
    Promise.all([details.versionIn(ann), details.versionIn(ben)]);
  expect(await both()).toEqual([undefined, undefined]);
  await details.noteVersion(ann, 3);
  expect(await both()).toEqual([3, undefined]);
  await details.noteVersion(ben, 7);
  await details.noteVersion(ann, 2);
  expect(await both()).toEqual([2, 7]);
  await details.noteVersion(ann, undefined);
  expect(await both()).toEqual([undefined, 7]);
};

describe('[job-cycle] the details that a folder has', () => {
  it('are noted for one person at a time in FakeFolderDetails', async () => {
    await notes(new FakeFolderDetails());
  });

  it.each(DATABASES)('are noted for one person at a time in %s', async (_name, open) => {
    await withPeople(open, async (_database, details) => {
      await notes(details);
    });
  });

  it.each(DATABASES)('are unknown for somebody who is not in %s', async (_name, open) => {
    await withPeople(open, async (database, details) => {
      await createPersonRepository(database).removeWithoutFolder(ann);
      await details.noteVersion(ann, 1);
      expect(await details.versionIn(ann)).toBeUndefined();
    });
  });

  it('are unknown when what SQLite has there is no number', async () => {
    await withPeople(openTestSqlite, async ({ db }, details) => {
      for (const damaged of [sql`'marker'`, sql`x'01'`, sql`1.5`, sql`-1`]) {
        db.run(sql`update person set folder_profile_version = ${damaged}`);
        expect(await details.versionIn(ann)).toBeUndefined();
      }
      expect(await createPersonRepository(database(db)).find(ann)).toBeDefined();
    });
  });
});

const database = (db: TestDatabase['db']): TestDatabase =>
  ({ dialect: 'sqlite', db }) as unknown as TestDatabase;

/**
 * After damage the version of a person can be lower than the one that their folder has. A new version that
 * is the same as that one would say that the folder has the new details, and letters with the old ones
 * would go.
 */
describe.each(DATABASES)('[job-cycle] a new version of the details in %s', (_name, open) => {
  const { profile } = newPerson(ann);
  const moved = { ...profile, city: 'Perth' };
  const versionOf = async (from: TestDatabase): Promise<number | undefined> =>
    (await createPersonRepository(from).find(ann))?.profileVersion;

  it('is never the one that the folder has, after a change', async () => {
    await withPeople(open, async (from, details) => {
      await details.noteVersion(ann, 2);
      expect(await createPersonRepository(from).changeProfile(ann, 1, { profile: moved })).toBe(
        'saved',
      );
      expect(await versionOf(from)).toBe(3);
      expect(await details.versionIn(ann)).toBe(2);
    });
  });

  it('is never the one that the folder has, when somebody is entered anew', async () => {
    await withPeople(open, async (from, details) => {
      await details.noteVersion(ann, 2);
      const { person } = from.schema;
      await from.db
        .update(person)
        .set({ otherEmails: sql`'5'` })
        .where(eq(person.id, ann));
      const repository = createPersonRepository(from);
      expect(await repository.replaceUnreadable(ann, { profile: moved })).toBe('saved');
      expect(await versionOf(from)).toBe(3);
    });
  });

  it('is never the one that the folder has, when a consent is taken back', async () => {
    await withPeople(open, async (from, details) => {
      await details.noteVersion(ann, 2);
      const takenBack = { by: owner, at: START };
      expect(await createPersonRepository(from).takeBackConsent(ann, takenBack)).toBe(true);
      expect(await versionOf(from)).toBe(3);
    });
  });
});
