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
// By path, not by name: this package does not depend on the other one, only these tests do.
import { DiskPersonFolders } from '../../../jobs/src/index.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { APP, seedAccounts } from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';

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
  profile: { name, email: 'requests@example.org', country: 'United Kingdom', place: 'uk' },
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
