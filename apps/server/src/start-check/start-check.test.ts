import {
  CredentialStore,
  PROBLEM_CODES,
  PersonFolderError,
  UpstreamError,
  asAccountId,
  asPersonId,
  Secret,
  type Actor,
  type PersonId,
  type StartCheckAnswer,
} from '@unlisted/core';
import {
  FakeCredentialRepository,
  FakePersonFolders,
  FakePersonRepository,
  FakeRecordSizes,
  FakeTimers,
} from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { compose, composeStartCheck, type Container } from '../compose.js';
import type { JobLimits } from '../job-isolation/find-job-limits.js';
import { as, fakeAdapters, fakeApp, origin, signedInByHeader } from '../test-support.js';

/** All data is synthetic. */
const admin: Actor = { accountId: asAccountId('admin'), role: 'admin' };
const owner: Actor = { accountId: asAccountId('owner'), role: 'user' };
const ANN = asPersonId('3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b');
const BEN = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const ADDRESS = '/api/admin/start-check';
const OTHER_KEY = Buffer.alloc(32, 2).toString('base64');
const PASSWORD = 'synthetic-app-password';

/** The real app, in which nothing is wrong unless a test says so. */
async function world(settings: Readonly<Record<string, string>> = {}) {
  const timers = new FakeTimers();
  const adapters = { ...fakeAdapters(), timers };
  const people = new FakePersonRepository();
  const credentialRepository = new FakeCredentialRepository();
  const folders = new FakePersonFolders(people);
  await folders.setUp();
  const recordSizes = new FakeRecordSizes();
  const { config } = fakeApp(settings).container;
  const container = compose(config, {
    ...{ ...adapters, people, folders, credentialRepository, recordSizes },
    actorSource: signedInByHeader([admin, owner]),
  });
  const findJobLimits = vi.fn((): Promise<JobLimits> => Promise.resolve({ kind: 'full' }));
  const checkUpstream = vi.fn((): Promise<void> => Promise.resolve());
  const worker = { hasSetUp: true };
  const startCheck = composeStartCheck(container, {
    ...{ checkUpstream, folders, findJobLimits, worker },
    repositories: { people, credentialRepository },
  });
  const app = buildApp(container, { startCheck });
  const ask = (who = admin, openedAt = config.baseUrl) =>
    app.inject({ method: 'GET', url: ADDRESS, query: { openedAt }, headers: as(who) });
  const look = async (openedAt?: string) => (await ask(admin, openedAt)).json<StartCheckAnswer>();
  /** Somebody new with a mailbox, whose password is sealed with the key of this app. */
  const saveMailbox = async (personId: PersonId, { secretBox }: Container = container) => {
    people.addWithoutProfile(personId, owner.accountId);
    await new CredentialStore(credentialRepository, secretBox, container.ids).saveMailConnection({
      ...{ id: undefined, personId, kind: 'smtp', preset: undefined, settings: {} },
      secret: new Secret(PASSWORD),
    });
  };
  const { logger } = adapters;
  return {
    ...{
      ask,
      checkUpstream,
      findJobLimits,
      folders,
      logger,
      look,
      people,
      saveMailbox,
      startCheck,
    },
    ...{ credentialRepository, recordSizes, timers, worker },
    largeRecords: container.largeRecords,
  };
}

/** What is not right, by what it is about. */
const wrong = ({ points }: StartCheckAnswer) =>
  points.flatMap((point) =>
    point.state === 'right'
      ? []
      : [[point.what, point.state, point.state === 'not-known' ? point.code : point.problem.code]],
  );
const detailOf = ({ points }: StartCheckAnswer): string =>
  points.map((point) => ('problem' in point ? point.problem.detail : '')).join('');

describe('[start-check] what an admin sees after the first start', () => {
  it('names each thing that the app has looked at, and the address in the settings', async () => {
    const { look } = await world();
    expect(await look()).toEqual({
      address: origin,
      hasMailboxes: false,
      points: [
        { what: 'address', state: 'right' },
        { what: 'data', state: 'right' },
        { what: 'key', state: 'right' },
        { what: 'limits', state: 'right' },
        { what: 'tool', state: 'right' },
      ],
    });
  });

  it('is for admins only, and looks at nothing for anybody else', async () => {
    const { ask, checkUpstream, findJobLimits, folders, startCheck } = await world();
    const check = vi.spyOn(folders, 'check');
    const { statusCode, body } = await ask(owner);
    expect(statusCode).toBe(403);
    expect(body).not.toMatch(/points|"address"/);
    expect(check).not.toHaveBeenCalled();
    // Also if the route forgot to ask.
    expect(await startCheck.look(owner, origin)).toBeUndefined();
    expect(findJobLimits).not.toHaveBeenCalled();
    expect(checkUpstream).not.toHaveBeenCalled();
  });

  it('has the code of a problem, with its sentence', async () => {
    const { look, folders } = await world();
    folders.mounted = false;
    const { points } = await look();
    expect(points[1]).toEqual({
      what: 'data',
      state: 'wrong',
      problem: {
        code: 'DISK-02',
        sentence: PROBLEM_CODES['DISK-02'],
        detail: expect.stringMatching(/[^.]\.$/) as string,
      },
    });
  });

  it('writes only the code of what is wrong in the log', async () => {
    const { look, folders, logger } = await world({});
    await look();
    expect(logger.entries).toEqual([]);
    folders.mounted = false;
    await look();
    expect(logger.entries).toMatchObject([{ level: 'warn', fields: { problemCode: 'DISK-02' } }]);
  });
});

describe('[start-check] looking again', () => {
  it('looks at the folders anew each time', async () => {
    const { look, folders } = await world();
    folders.mounted = false;
    expect(wrong(await look())).toEqual([['data', 'wrong', 'DISK-02']]);
    folders.mounted = true;
    expect(wrong(await look())).toEqual([]);
  });

  it('looks at the limits of the jobs anew each time', async () => {
    const { look, findJobLimits } = await world();
    findJobLimits.mockResolvedValueOnce({ kind: 'none', reason: 'something is missing' });
    const first = await look();
    expect(wrong(first)).toEqual([['limits', 'wrong', 'JOB-01']]);
    expect(detailOf(first)).toContain('something is missing');
    expect(wrong(await look())).toEqual([]);
  });

  it('looks at the limits once for those who ask at the same moment', async () => {
    const { look, findJobLimits } = await world();
    await Promise.all([look(), look(), look()]);
    expect(findJobLimits).toHaveBeenCalledTimes(1);
    await look();
    expect(findJobLimits).toHaveBeenCalledTimes(2);
  });

  it('looks anew after a look that failed', async () => {
    const { look, findJobLimits } = await world();
    findJobLimits.mockRejectedValueOnce(new Error('made up'));
    expect(wrong(await look())).toEqual([['limits', 'not-known', 'APP-01']]);
    expect(wrong(await look())).toEqual([]);
  });

  it('looks at the removal tool anew each time', async () => {
    const { look, checkUpstream } = await world();
    checkUpstream.mockRejectedValueOnce(
      new UpstreamError('not-finished', 'No job was started: made up', 'JOB-05'),
    );
    const first = await look();
    expect(wrong(first)).toEqual([['tool', 'wrong', 'JOB-05']]);
    expect(detailOf(first)).toMatch(/no letter is written or sent.*made up\.$/);
    expect(wrong(await look())).toEqual([]);
  });
});

describe('[start-check] a look that fails unexpectedly', () => {
  type World = Awaited<ReturnType<typeof world>>;
  const LOOKS: readonly [
    string,
    (from: World) => { mockReturnValue: (it: Promise<never>) => unknown },
  ][] = [
    ['data', ({ folders }) => vi.spyOn(folders, 'check')],
    ['key', ({ people }) => vi.spyOn(people, 'listWithFolder')],
    ['limits', ({ findJobLimits }) => findJobLimits],
    ['tool', ({ checkUpstream }) => checkUpstream],
  ];

  it.each(LOOKS)('is never right, and leaves the others as they are: %s', async (what, lookOf) => {
    const its = await world({ BASE_URL: 'http://192.168.1.5:3000', ALLOW_HTTP_SIGN_IN: 'true' });
    lookOf(its).mockReturnValue(Promise.reject(new Error('/made-up/path')));
    const answer = await its.look();
    expect(wrong(answer)).toEqual([
      ['address', 'weaker', 'START-26'],
      [what, 'not-known', 'APP-01'],
    ]);
    expect(answer.points).toHaveLength(5);
    expect(its.logger.entries).toMatchObject([
      { level: 'warn', fields: { what, error: 'Error', problemCode: 'APP-01' } },
    ]);
    expect(JSON.stringify([answer, its.logger.entries])).not.toContain('made-up');
  });

  it.each(LOOKS)(
    'has a limit, and does not begin a second time beside it: %s',
    async (what, lookOf) => {
      const its = await world();
      const { logger, startCheck, timers } = its;
      const before = timers.count;
      const looked = lookOf(its);
      looked.mockReturnValue(new Promise<never>(() => undefined));
      for (let time = 0; time < 2; time += 1) {
        const looking = startCheck.look(admin, origin);
        await timers.advance(50_000);
        const answer = await looking;
        expect(answer && wrong(answer)).toEqual([[what, 'not-known', 'APP-01']]);
      }
      expect(looked).toHaveBeenCalledTimes(1);
      expect(logger.entries).toHaveLength(2);
      expect(timers.count).toBe(before);
    },
  );
});

describe('[start-check] the address', () => {
  it('is wrong when the page was opened at another one', async () => {
    const { look } = await world({ BASE_URL: 'https://unlisted.example.org' });
    const answer = await look('https://other.example.org');
    expect(wrong(answer)).toEqual([['address', 'wrong', 'ADDRESS-01']]);
    expect(detailOf(answer)).toContain('https://unlisted.example.org');
    // What the page sent is not repeated.
    expect(JSON.stringify(answer)).not.toContain('other.example.org');
    expect(wrong(await look())).toEqual([]);
  });

  it('is weaker without encryption, where the operator accepted that', async () => {
    const settings = { BASE_URL: 'http://192.168.1.5:3000', ALLOW_HTTP_SIGN_IN: 'true' };
    const { look } = await world(settings);
    expect(wrong(await look())).toEqual([['address', 'weaker', 'START-26']]);
  });
});

describe('[start-check] the place for the data', () => {
  it('says what the system refused, with its code', async () => {
    const { look, folders } = await world();
    const refusal = new PersonFolderError('disk', 'The folder cannot be used (EROFS)', 'everybody');
    vi.spyOn(folders, 'check').mockRejectedValue(refusal);
    const answer = await look();
    expect(wrong(answer)).toEqual([['data', 'wrong', 'DISK-01']]);
    expect(detailOf(answer)).toBe('The folder cannot be used (EROFS).');
  });

  it('is still wrong once it is solved, until the app starts again and its jobs with it', async () => {
    const { look, folders, worker } = await world();
    worker.hasSetUp = false;
    folders.mounted = false;
    expect(detailOf(await look())).toMatch(/start Unlisted again\.$/);
    folders.mounted = true;
    const answer = await look();
    expect(wrong(answer)).toEqual([['data', 'wrong', 'DISK-02']]);
    expect(detailOf(answer)).toMatch(/It is right now, so start Unlisted again\.$/);
  });
});

describe('[start-check] the key', () => {
  it('was tried on every mailbox, also of somebody whose folder is not there yet', async () => {
    const { look, people, saveMailbox } = await world();
    await saveMailbox(ANN);
    await people.recordFolder(ANN);
    expect(await look()).toMatchObject({ hasMailboxes: true });
    const other = fakeApp({ SECRET_KEY: OTHER_KEY }).container;
    await saveMailbox(BEN, other);
    const answer = await look();
    expect(wrong(answer)).toEqual([['key', 'wrong', 'KEY-01']]);
    expect(detailOf(answer)).toContain('at least one saved mailbox password');
  });

  it('is wrong for every password after a change, and nobody is named', async () => {
    const { look, people, saveMailbox } = await world();
    await saveMailbox(ANN, fakeApp({ SECRET_KEY: OTHER_KEY }).container);
    await people.recordFolder(ANN);
    const answer = await look();
    expect(detailOf(answer)).toContain('every saved mailbox password');
    const words = JSON.stringify(answer);
    for (const hidden of [ANN, PASSWORD, OTHER_KEY, Buffer.alloc(32, 1).toString('base64')]) {
      expect(words).not.toContain(hidden);
    }
  });
});

describe('[start-check] the limits of the jobs', () => {
  it.each<[JobLimits, string, string]>([
    [{ kind: 'weaker', reason: 'no Landlock', isKeyOpen: true }, 'weaker', 'JOB-03'],
    [{ kind: 'no-port-limits' }, 'weaker', 'JOB-04'],
    [{ kind: 'check-failed', reason: 'made up' }, 'wrong', 'JOB-02'],
  ])('%o', async (limits, state, code) => {
    const { look, findJobLimits } = await world();
    findJobLimits.mockResolvedValue(limits);
    expect(wrong(await look())).toEqual([['limits', state, code]]);
  });

  it('are right on nearly every system of today', async () => {
    const { look, findJobLimits } = await world();
    findJobLimits.mockResolvedValue({ kind: 'no-udp-limits' });
    expect(wrong(await look())).toEqual([]);
  });
});

describe('[record-size-warning] records that get too large', () => {
  const MIB = 1024 * 1024;

  it('are in the check long before the app cannot read them, without saying whose they are', async () => {
    const { folders, largeRecords, look, people, recordSizes } = await world();
    const withSize = async (id: PersonId, bytes: number) => {
      recordSizes.set(id, bytes);
      await largeRecords.look();
      return look();
    };
    for (const id of [ANN, BEN]) {
      people.addWithoutProfile(id, owner.accountId);
      await folders.create(id);
    }
    expect(wrong(await withSize(ANN, 16 * MIB - 1))).toEqual([]);

    const answer = await withSize(ANN, 17.5 * MIB);
    expect(wrong(answer)).toEqual([['data', 'weaker', 'RECORD-03']]);
    expect(detailOf(answer)).toMatch(/one person has 17\.5 MiB\. Above 32\.0 MiB/);
    expect(JSON.stringify(answer)).not.toContain(ANN);

    const both = detailOf(await withSize(BEN, 20 * MIB));
    expect(both).toMatch(/2 people are large\. The largest has 20\.0 MiB/);
  });
});
