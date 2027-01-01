import { cp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  RequestReadModel,
  type RequestChanges,
  type RequestRepository,
  type UpstreamRecord,
} from '@unlisted/core';
import {
  FakeClock,
  FakeRequestRepository,
  RecordingLogger,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  fixtureHome,
  fixtureNames,
} from '../../../upstream-adapter/src/state/fixtures.test-helper.js';
import { START, withTempFolder } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { CONTRACT_PEOPLE, ann, ben, storedOf } from './request-repository-contract.js';
import { readFolder, seedPeople, testDatabases } from './test-support.js';

// What upstream really wrote, through the real reader and into real databases. What is stored is
// compared with what the fake has. `recorded-states-read-model.test.ts` in the adapter compares that
// with the files, because only the adapter knows what is in them.

type Change = (record: UpstreamRecord) => UpstreamRecord;

interface Rebuilding {
  readonly repository: RequestRepository;
  readonly fake: FakeRequestRepository;
  readonly logger: RecordingLogger;
  /** Into the database, and into the fake. */
  readonly model: RequestReadModel;
  readonly fakeModel: RequestReadModel;
  /** What each rebuild has written into the database. */
  readonly written: RequestChanges[];
  /** The person's folder. */
  readonly home: string;
  /** From now on this is done to what is read. */
  readonly alter: (change: Change) => void;
}

describe.each(testDatabases())('[read-model] recorded states in %s', (_name, open) => {
  async function withRecord(
    fixture: string,
    run: (rebuilding: Rebuilding) => Promise<void>,
  ): Promise<void> {
    const database = await open();
    try {
      await seedPeople(database, CONTRACT_PEOPLE);
      await withTempFolder(async (folder) => {
        const home = join(folder, 'person');
        await cp(fixtureHome(fixture), home, { recursive: true });
        const repository = createRequestRepository(database);
        const fake = new FakeRequestRepository();
        const written: RequestChanges[] = [];
        const logger = new RecordingLogger();
        let altered: Change = (record) => record;
        const parts = {
          gateway: { readRecord: async () => altered(await readFolder(home)) },
          clock: new FakeClock(START),
          logger,
        };
        await run({
          repository,
          fake,
          logger,
          model: new RequestReadModel({
            jobs: noJobsKnown,
            sendings: nothingInDoubt,
            ...parts,
            repository: {
              load: (person) => repository.load(person),
              listKeptBack: (person) => repository.listKeptBack(person),
              save: (person, basedOn, changes) => {
                written.push(changes);
                return repository.save(person, basedOn, changes);
              },
            },
          }),
          fakeModel: new RequestReadModel({
            jobs: noJobsKnown,
            sendings: nothingInDoubt,
            ...parts,
            repository: fake,
          }),
          written,
          home,
          alter: (change) => {
            altered = change;
          },
        });
      });
    } finally {
      await database.close();
    }
  }

  it.each(fixtureNames())('match %s, and a second rebuild changes nothing', async (fixture) => {
    await withRecord(fixture, async ({ repository, fake, model, fakeModel, logger, written }) => {
      expect(await model.rebuild(ann)).toMatchObject({ ok: true, before: undefined });
      await fakeModel.rebuild(ann);
      const stored = await storedOf(repository, ann);
      expect(stored.requests.length).toBeGreaterThan(0);
      const { version, lettersVersion } = stored;
      expect(stored).toStrictEqual({ ...(await storedOf(fake, ann)), version, lettersVersion });
      expect(await repository.list(ann)).toStrictEqual(await fake.list(ann));
      for (const { ref } of stored.requests) {
        expect(await repository.find(ann, ref)).toStrictEqual(await fake.find(ann, ref));
      }

      expect(await model.rebuild(ann)).toMatchObject({ ok: true });
      expect({ ...(await storedOf(repository, ann)), version: stored.version }).toEqual(stored);
      expect(written[1]).toMatchObject({ changed: [], removed: [], waiting: undefined, sent: [] });
      expect(logger.entries).toEqual([]);
    });
  });

  it.each([
    ['damaged', async (file: string) => writeFile(file, (await readFile(file)).subarray(0, 999))],
    ['empty', (file: string) => writeFile(file, '')],
    ['missing', (file: string) => rm(file)],
  ])('stay as they are when the file is %s, with a problem', async (_case, spoil) => {
    await withRecord('v1228', async ({ repository, model, logger, home }) => {
      await model.rebuild(ann);
      const before = await storedOf(repository, ann);
      for (const name of await readdir(home)) await spoil(join(home, name));
      expect(await model.rebuild(ann)).toMatchObject({ ok: false });
      expect(await storedOf(repository, ann)).toEqual(before);
      expect(logger.entries).toMatchObject([{ level: 'error', fields: { personId: ann } }]);
    });
  });

  it('keep each letter that went when upstream has its text no longer', async () => {
    await withRecord('v1228', async ({ repository, model, alter }) => {
      await model.rebuild(ann);
      const { sent } = await storedOf(repository, ann);
      expect(sent.length).toBeGreaterThan(1);
      alter(({ requests, ...rest }) => ({
        ...rest,
        requests: requests.map((request) => ({ ...request, sentLetter: 'unknown' })),
      }));
      expect(await model.rebuild(ann)).toMatchObject({ ok: true });
      expect((await storedOf(repository, ann)).sent).toEqual(sent);
    });
  });

  it('of one person leave the rows of another alone, although the references are equal', async () => {
    await withRecord('v1228', async ({ repository, model, alter }) => {
      await model.rebuild(ben);
      const before = await storedOf(repository, ben);
      await model.rebuild(ann);
      alter(({ requests, ...rest }) => ({
        ...rest,
        requests: requests.map((request) => ({ ...request, state: 'done' })),
      }));
      await model.rebuild(ann);
      const states = new Set((await repository.list(ann)).requests.map(({ state }) => state));
      expect(states).toEqual(new Set(['done']));
      expect(await storedOf(repository, ben)).toEqual(before);
    });
  });

  it('take no notice of a field that a later upstream adds', async () => {
    await withRecord('v1228', async ({ repository, model, alter }) => {
      await model.rebuild(ann);
      const before = await storedOf(repository, ann);
      alter(({ requests, ...rest }) => ({
        ...rest,
        requests: requests.map((request) => ({
          ...request,
          numbers: [{ number: 'CASE-77', from: 'marker' }],
        })),
      }));
      expect(await model.rebuild(ann)).toMatchObject({ ok: true });
      const after = await storedOf(repository, ann);
      expect({ ...after, version: before.version }).toEqual(before);
      expect(JSON.stringify(after)).not.toContain('CASE-77');
    });
  });
});
