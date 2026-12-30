import { FakePersonFolders, FakePersonRepository, RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asPersonId, type PersonId } from '../ids.js';
import { PersonFolderError } from '../ports/person-folders.js';
import { NewPersonFolders } from './new-person-folders.js';
import { BEN, ZOE } from './test-support.js';

const zoe = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const ben = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002');
const owner = asAccountId('account-owner');

interface World {
  readonly repository: FakePersonRepository;
  readonly folders: FakePersonFolders;
  readonly logger: RecordingLogger;
  /** What the app does at every start. */
  readonly start: () => Promise<void>;
}

/** The app stopped after it saved both people, before it made a folder. */
async function world(): Promise<World> {
  const repository = new FakePersonRepository();
  const folders = new FakePersonFolders(repository);
  const logger = new RecordingLogger();
  await folders.setUp();
  const settings = { startingSet: 'all', workContacts: true, reviewMode: 'every_batch' } as const;
  for (const [id, profile] of [
    [zoe, ZOE],
    [ben, BEN],
  ] as const) {
    const displayName = profile.name;
    await repository.add({ id, owner, displayName, ...settings, profile, consent: undefined });
  }
  const service = new NewPersonFolders(repository, folders, logger);
  return { repository, folders, logger, start: () => service.makeMissing() };
}

describe('[isolation-rule-1] a start after the app stopped while it added people', () => {
  it('makes the folders that were not recorded', async () => {
    const { repository, folders, logger, start } = await world();
    await start();
    expect(await folders.open(zoe)).toContain(zoe);
    expect(await folders.open(ben)).toContain(ben);
    expect(await repository.listWithoutFolder()).toEqual([]);
    expect(logger.entries).toMatchObject([{ level: 'info', fields: { people: 2 } }]);
    await start();
    expect(logger.entries).toHaveLength(1);
  });

  it('makes no folder in place of one that was recorded and is gone', async () => {
    const { folders, start } = await world();
    await start();
    folders.lose(ben);
    await start();
    await expect(folders.open(ben)).rejects.toMatchObject({ problem: 'missing' });
  });

  it('keeps everybody when the data is not there, says so once, and does it at the next start', async () => {
    const { repository, folders, logger, start } = await world();
    folders.mounted = false;
    await start();
    expect(await repository.listWithoutFolder()).toEqual([zoe, ben]);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message:
          'The folders of new people could not be made. Nothing is sent for them. ' +
          'The app tries again at the next start',
        fields: { people: 2, error: 'PersonFolderError', problem: 'no-data', affects: 'everybody' },
      },
    ]);
    folders.mounted = true;
    await start();
    expect(await repository.listWithoutFolder()).toEqual([]);
    expect(await folders.open(zoe)).toContain(zoe);
  });

  it('goes on with the others when it fails for one of them', async () => {
    const { repository, folders, logger, start } = await world();
    const create = folders.create.bind(folders);
    folders.create = (personId: PersonId) =>
      personId === zoe
        ? Promise.reject(new PersonFolderError('unsafe', 'marker', 'this-person'))
        : create(personId);
    await start();
    expect(await repository.listWithoutFolder()).toEqual([zoe]);
    expect(await folders.open(ben)).toContain(ben);
    expect(logger.entries).toMatchObject([
      { level: 'error', fields: { problem: 'unsafe', affects: 'this-person' } },
      { level: 'info', fields: { people: 1 } },
    ]);
    expect(logger.contains('marker')).toBe(false);
    expect(logger.contains(ZOE.name)).toBe(false);
  });

  it('takes it as done when another process of the app made the folder just now', async () => {
    const { folders, logger, start } = await world();
    await folders.create(zoe);
    const repository = { listWithoutFolder: () => Promise.resolve([zoe]) };
    await new NewPersonFolders(repository, folders, logger).makeMissing();
    expect(logger.entries).toEqual([]);
    await start();
    expect(await folders.open(ben)).toContain(ben);
  });

  it('passes on the error of the database, which cannot say who is new', async () => {
    const { folders, logger } = await world();
    const broken = new Error('The database is gone');
    const repository = { listWithoutFolder: () => Promise.reject(broken) };
    const service = new NewPersonFolders(repository, folders, logger);
    await expect(service.makeMissing()).rejects.toBe(broken);
  });
});
