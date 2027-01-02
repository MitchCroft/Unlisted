import { randomUUID } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AccessService, NewPersonFolders, People, asAccountId } from '@unlisted/core';
import type {
  Actor,
  KnownPeople,
  NewPersonInput,
  PersonFolders,
  PersonId,
  PersonRepository,
  PlaceList,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { sql, type SQL } from 'drizzle-orm';
import { expect } from 'vitest';
// By path, not by name: this package does not depend on the other one, only these tests do.
import { DiskPersonFolders } from '../../../jobs/src/index.js';
import { migrationsFolderFor } from '../migrations.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { APP, START, readJournal, seedAccounts, seedOldAccounts } from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';
import { ann } from './person-repository-contract.js';

/** Helpers for the tests of people with a real disk and several processes. All data is synthetic. */

export const owner: Actor = { accountId: asAccountId('account-owner'), role: 'user' };

const PLACES: PlaceList = {
  places: [{ key: 'uk', countries: ['GB'] }],
  countries: [{ code: 'GB', name: 'United Kingdom', otherNames: [] }],
  regions: [],
};

export async function seedOwner(database: AppDatabase): Promise<void> {
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  const { db, schema } = database as SqliteAppDatabase;
  await db.insert(schema.account).values(seedAccounts([owner.accountId]));
}

export const named = (name: string): NewPersonInput => ({
  profile: {
    name,
    email: 'requests@example.org',
    city: 'Leeds',
    country: 'United Kingdom',
    place: 'uk',
  },
  consent: { givenFor: 'self', wording: `The text that ${name} saw` },
});

/** What the app has while it runs, on one database and one disk. */
export interface RunningApp {
  readonly people: People;
  readonly repository: PersonRepository;
  readonly known: KnownPeople;
  readonly folders: DiskPersonFolders;
  readonly logger: RecordingLogger;
}

/** Everything that `People` and the folders ask or tell a database or a disk goes through `step`. */
type Steps = <Part extends object>(part: Part) => Part;

/** Starts the app, as the composition root will: folders first, then the people who have none. */
export async function startApp(
  database: AppDatabase,
  dataRoot: string,
  steps: Steps = (part) => part,
): Promise<RunningApp> {
  await mkdir(dataRoot, { recursive: true, mode: 0o755 });
  const logger = new RecordingLogger();
  const repository = steps(createPersonRepository(database));
  const known = steps(createKnownPeople(database, APP.clock));
  const folders = new DiskPersonFolders({ dataRoot, people: known, userId: process.geteuid?.() });
  await folders.setUp();
  await new NewPersonFolders(repository, folders, logger).makeMissing();
  const people = peopleWith({ database, repository, folders, logger });
  return { people, repository, known, folders, logger };
}

type PeopleParts = Pick<RunningApp, 'repository' | 'logger'> & {
  readonly database: AppDatabase;
  readonly folders: PersonFolders;
};

/** What a request goes through, with the real access check on the same database. */
export const peopleWith = ({ database, ...parts }: PeopleParts): People =>
  new People({
    ...parts,
    // The trail has tests of its own, and takes no account with a name for an id.
    audit: { add: () => Promise.resolve() },
    access: new AccessService(database.accessRepository),
    places: PLACES,
    clock: APP.clock,
    ids: { newId: randomUUID },
  });

/**
 * Whom the app has, after checking that nobody is half there: each has details, the consent to them and
 * a folder of their own, and there is no folder besides.
 */
export async function wholePeople(app: RunningApp, dataRoot: string): Promise<readonly string[]> {
  const { ids } = await app.repository.listFor(owner.accountId);
  const names = await Promise.all(ids.map((id) => nameOfWhole(app, id)));
  const onDisk = await readdir(join(dataRoot, 'people'));
  if (onDisk.sort().join() !== [...ids].sort().join()) throw new Error('Other folders than people');
  return names.sort();
}

async function nameOfWhole({ repository, folders }: RunningApp, id: PersonId): Promise<string> {
  await folders.open(id);
  const person = await repository.find(id);
  const name = person?.profile?.name;
  if (name === undefined) throw new Error('A person without details');
  if (person?.consent?.wording !== `The text that ${name} saw`) {
    throw new Error('A person without their own consent');
  }
  return name;
}

const { entries } = await readJournal(migrationsFolderFor('sqlite'));
/** Every version that an app of before may have left behind: how many migrations it had. */
export const OLDER_VERSIONS = entries.map((_entry, index) => index).slice(1);
/** The first version that stores the details and consents. */
const WITH_CONSENTS = 4;
const helper = asAccountId('account-helper');

/** Ann, with her consent where that version stores one, and shared with a helper. */
export async function addToOlder(
  database: AppDatabase,
  version: number,
  run: (statement: SQL) => Promise<unknown>,
): Promise<void> {
  // By hand, because the tables that the app knows have columns that this version had not.
  await run(seedOldAccounts([owner.accountId, helper], database.dialect));
  await run(sql`insert into person (id, owner_account_id, display_name, jurisdiction, review_mode, autopilot, status)
    values (${ann}, ${owner.accountId}, 'Old Example', 'australia', 'every_batch', false, 'active')`);
  await run(
    sql`insert into person_access (person_id, account_id, rights) values (${ann}, ${helper}, 'manage')`,
  );
  if (version < WITH_CONSENTS) return;
  await run(
    sql`update person set full_name = 'Ann Example', email = 'requests@example.org', profile_version = 1`,
  );
  await run(sql`insert into consent (person_id, number, profile_version, given_by, given_at, given_for, wording)
    select ${ann}, 1, 1, id, created_at, 'self', 'I agreed before' from account where id = ${owner.accountId}`);
}

/**
 * All of that is there after the upgrade, nobody may do more than before, nobody else is written to, and
 * the consent can be taken back.
 */
export async function expectUpgraded(database: AppDatabase, version: number): Promise<void> {
  const repository = createPersonRepository(database);
  const hadConsent = version >= WITH_CONSENTS;
  const before = await repository.find(ann);
  expect(before?.consent?.wording).toBe(hadConsent ? 'I agreed before' : undefined);
  // Nobody was asked about sellers of work contacts, so nothing is sent to them.
  expect(before?.workContacts).toBe(false);
  // Nobody was asked whether they send by hand, so the overview goes on about the missing mailbox.
  expect(before?.sendsByHand).toBe(false);
  expect(await repository.rememberByHand(ann, true)).toBe(true);
  expect(await repository.find(ann)).toEqual({ ...before, sendsByHand: true });
  expect(await repository.rememberByHand(ann, false)).toBe(true);
  expect(await repository.changeSettings(ann, { workContacts: true })).toBe(true);
  expect(await repository.find(ann)).toEqual({ ...before, workContacts: true });
  expect(await database.accessRepository.findGrant(ann, helper)).toEqual({
    right: 'manage',
    permissions: [],
  });
  const takenBack = { by: owner.accountId, at: START };
  expect(await repository.takeBackConsent(ann, takenBack)).toBe(hadConsent);
  expect((await repository.find(ann))?.consent).toBeUndefined();
  const history = await repository.listConsents(ann);
  expect(history).toMatchObject(hadConsent ? [{ takenBack }] : []);
}
