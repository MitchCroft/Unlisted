import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asJobId, JOB_KINDS, type JobId, type JobKind, type PersonId } from '@unlisted/core';
import { describe, expect, it, vi } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import {
  createEventRepository,
  createJobRepository,
  openDatabase,
  type AppDatabase,
} from '../../../db/src/index.js';
import { named, owner, seedOwner, startApp } from '../../../db/src/people/test-support.js';
import { APP } from '../../../db/src/test-support.js';
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import { sandboxOnThisMachine } from '../../../upstream-adapter/src/sandbox/sandbox-for-tests.test-helper.js';
import {
  installStandIn,
  StandInNotes,
} from '../../../upstream-adapter/src/stand-in-installation.test-helper.js';
import { readUpstreamRecord } from '../../../upstream-adapter/src/state/index.js';
import { RecordingLogger } from '../recording-logger.js';
import {
  cleanUp,
  emptyFolder,
  entriesIn,
  freePort,
  type Entry,
} from './server-process.test-helper.js';

/**
 * The whole server with its real queue, runner, folders, launcher and sandbox, on a file of SQLite. Only
 * upstream is made up, and it notes what it was started with. All data is synthetic.
 */
const SECRET = Buffer.from('made-up-secret-of-32-characters!').toString('base64');
const NAMES = { ann: 'Ann Marker', ben: 'Ben Marker' };

const file = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));
const SERVER = file('apps/server/src/main.ts');
const OTHER_KERNEL = file('packages/upstream-adapter/src/sandbox/kernel.test-helper.py');

interface End {
  readonly exitCode: unknown;
  readonly signal: unknown;
}

interface Server {
  /** What it has written so far. */
  readonly written: { stdout: string; stderr: string };
  /** Tells it to stop, or ends it at once, and waits until it has ended. */
  readonly end: (signal?: 'SIGTERM' | 'SIGKILL') => Promise<End>;
}

/** A server that answers, on this kernel or on one that answers it differently. */
async function startServer(
  settings: Readonly<Record<string, string>>,
  kernel?: object,
): Promise<Server> {
  const port = String(await freePort());
  const node = ['--import', 'tsx'];
  const child = fork(SERVER, {
    // With another kernel, the server takes the place of the helper, in the same process.
    ...(kernel === undefined
      ? { execArgv: node }
      : {
          execPath: '/usr/bin/python3',
          execArgv: ['-I', OTHER_KERNEL, JSON.stringify(kernel), process.execPath, ...node],
        }),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      PATH: process.env['PATH'],
      BASE_URL: 'http://localhost:3000',
      LISTEN_ADDRESS: '127.0.0.1',
      PORT: port,
      ...settings,
    },
  });
  cleanUp.push(() => child.kill('SIGKILL'));
  const written = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'] as const) {
    child[name]?.on('data', (text: Buffer) => (written[name] += text.toString()));
  }
  await vi.waitFor(
    async () => {
      const answer = await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => undefined);
      expect({ status: answer?.status, ...written }).toMatchObject({ status: 200 });
    },
    { timeout: 30_000, interval: 50 },
  );
  return {
    written,
    end: async (signal = 'SIGTERM') => {
      const ended = once(child, 'close') as Promise<unknown[]>;
      child.kill(signal);
      const [exitCode, by] = await ended;
      return { exitCode, signal: by };
    },
  };
}

interface World {
  readonly settings: Readonly<Record<string, string>>;
  readonly database: AppDatabase;
  readonly ann: PersonId;
  readonly ben: PersonId;
  readonly folderOf: (person: PersonId) => string;
  readonly notes: (person: PersonId) => StandInNotes;
  /** Puts a job into the queue, as nothing in a browser can yet. */
  readonly queue: (person: PersonId, kind: JobKind) => Promise<JobId>;
  readonly stateOf: (person: PersonId, job: JobId) => Promise<string | undefined>;
  /** Waits until all of them have ended, and gives how. */
  readonly ends: (person: PersonId, ...jobs: readonly JobId[]) => Promise<readonly unknown[]>;
}

async function world(version?: string): Promise<World> {
  const folder = emptyFolder();
  const dataRoot = join(folder, 'data');
  const url = `sqlite:${join(folder, 'unlisted.db')}`;
  const database = await openDatabase({ url, ...APP, logger: new RecordingLogger() });
  cleanUp.push(() => void database.close());
  await seedOwner(database);
  const app = await startApp(database, dataRoot);
  const add = async (name: string): Promise<PersonId> => {
    const added = await app.people.add(owner, named(name));
    if (!added.ok) throw new Error('expected a person');
    return added.person.id;
  };
  const [ann, ben] = [await add(NAMES.ann), await add(NAMES.ben)];
  const jobs = createJobRepository(database);
  const stateOf = async (person: PersonId, job: JobId) => (await jobs.find(person, job))?.state;
  const folderOf = (person: PersonId) => join(dataRoot, 'people', person);
  let queued = 0;
  return {
    settings: {
      DATA_ROOT: dataRoot,
      DATABASE_URL: url,
      SECRET_KEY: SECRET,
      UPSTREAM_FOLDER: installStandIn(join(folder, 'upstream'), version),
      LANG: 'C.UTF-8',
      MADE_UP_PASSWORD: 'made-up-password',
    },
    database,
    ann,
    ben,
    folderOf,
    notes: (person) => new StandInNotes(folderOf(person)),
    queue: async (personId, kind) => {
      const id = asJobId(randomUUID());
      const createdAt = new Date(APP.clock.now().getTime() + (queued += 1));
      const job = { id, personId, kind, arguments: {}, requestedBy: owner.accountId, createdAt };
      await jobs.add(job);
      return id;
    },
    stateOf,
    ends: (person, ...ids) =>
      vi.waitFor(
        async () => {
          const states = await Promise.all(ids.map((id) => stateOf(person, id)));
          for (const state of states) expect(['done', 'failed']).toContain(state);
          return states;
        },
        { timeout: 40_000, interval: 50 },
      ),
  };
}

/** Until upstream has been asked to write letters and does not answer. */
const hangsFor = (notes: StandInNotes): Promise<void> =>
  vi.waitFor(
    () => {
      expect(notes.calls.at(-1)).toBe('fdb_write_letters');
    },
    { timeout: 40_000, interval: 50 },
  );

/** One that has ended can stay in the list of processes until somebody has asked how it ended. */
const isRunning = (id: number): boolean => {
  const status = `/proc/${String(id)}/stat`;
  return existsSync(status) && !readFileSync(status, 'utf8').includes(') Z ');
};

const failures = (server: Server): readonly Entry[] =>
  entriesIn(server.written.stdout).filter(({ message }) => message === 'A job failed');

const SLOW = { timeout: 120_000 };
const sandbox = await sandboxOnThisMachine();
const isSkipped = sandbox === undefined || sandbox.landlock === 0;

describe.skipIf(isSkipped)('[job-cycle] the server does the jobs in the queue', SLOW, () => {
  it('hands over the details once, writes letters, and stops at a record that was changed', async () => {
    const { settings, ann, ben, notes, queue, ends } = await world();
    const queued = [await queue(ann, 'prepare'), await queue(ann, 'prepare')];
    const server = await startServer(settings);
    expect(await ends(ann, ...queued)).toEqual(['done', 'done']);

    const of = notes(ann);
    const writing = [
      'fdb_import_brokers',
      'fdb_business',
      'fdb_write_letters',
      'fdb_forms',
      'fdb_chase',
    ];
    expect(of.calls).toEqual(['fdb_setup', ...writing, ...writing]);
    // The first one for the details, and then one for each job.
    expect(of.processes).toHaveLength(3);
    expect(notes(ben).processes).toEqual([]);

    of.changeRecord();
    const changed = of.record;
    expect(await ends(ann, await queue(ann, 'prepare'))).toEqual(['failed']);
    expect(of.processes).toHaveLength(3);
    expect(of.record).toBe(changed);
    // That is about her alone.
    expect(await ends(ben, await queue(ben, 'update_profile'))).toEqual(['done']);

    expect(await server.end()).toEqual({ exitCode: 0, signal: null });
    const { stdout, stderr } = server.written;
    expect(stderr).toBe('');
    expect(entriesIn(stdout)).toContainEqual(
      expect.objectContaining({ jobId: queued[0], letters: 2, forms: 0 }),
    );
    for (const personal of [
      ...Object.values(NAMES),
      'example.org',
      SECRET,
      settings['DATA_ROOT'],
    ]) {
      expect(stdout).not.toContain(personal);
    }
  });

  it('[isolation-rule-5] gives upstream only what it needs, and no secret of the app', async () => {
    const { settings, ann, notes, queue, ends } = await world();
    const server = await startServer({ ...settings, SETUP_TOKEN: 'made-up-code-of-the-operator' });
    expect(await ends(ann, await queue(ann, 'update_profile'))).toEqual(['done']);
    const [started] = notes(ann).processes;
    const environment = started?.environment ?? {};
    // Python can add the last one by itself.
    const names = Object.keys(environment).filter((name) => name !== 'LC_CTYPE');
    expect(names.sort()).toEqual(['FDB_HOME', 'FDB_SORT', 'LANG', 'PATH']);
    expect(environment['FDB_SORT']).toBe('off');
    expect(environment['PATH']).toBe(process.env['PATH']);
    await server.end();
  });

  // Those that send get their letters from an approval, and `act` says which letters it is about.
  it('does nothing for a job that reads mail, or that sends what nobody has approved', async () => {
    const { settings, ann, notes, queue, ends } = await world();
    // These three only write, and what they write waits for a yes.
    const writing: readonly JobKind[] = ['prepare', 'update_profile', 'chase'];
    const sending = JOB_KINDS.filter((kind) => !writing.includes(kind));
    const queued: JobId[] = [];
    for (const kind of sending) queued.push(await queue(ann, kind));
    const server = await startServer(settings);
    const results = await ends(ann, ...queued);
    expect(results).toEqual(sending.map(() => 'failed'));
    expect(notes(ann).processes).toEqual([]);
    await server.end();
  });
});

describe.skipIf(isSkipped)('[job-cycle] a job that is cut off', SLOW, () => {
  it('has ended when the server has stopped, and is not done again by itself', async () => {
    const { settings, ann, ben, database, notes, queue, ends, stateOf } = await world();
    notes(ann).hang();
    const [cutOff, waits] = [await queue(ann, 'prepare'), await queue(ann, 'update_profile')];
    const server = await startServer(settings);
    await hangsFor(notes(ann));
    const from = Date.now();
    expect(await server.end()).toEqual({ exitCode: 0, signal: null });
    expect(Date.now() - from).toBeLessThan(8_000);
    const before = notes(ann).processes;
    for (const { process: id } of before) expect(isRunning(id)).toBe(false);
    expect([await stateOf(ann, cutOff), await stateOf(ann, waits)]).toEqual(['failed', 'queued']);

    notes(ann).goOn();
    const next = await startServer(settings);
    expect(await ends(ann, waits)).toEqual(['done']);
    expect(await ends(ben, await queue(ben, 'update_profile'))).toEqual(['done']);
    // Only the one that had waited.
    expect(notes(ann).processes).toHaveLength(before.length + 1);
    expect(notes(ann).calls.filter((tool) => tool === 'fdb_write_letters')).toHaveLength(1);
    expect(await stateOf(ann, cutOff)).toBe('failed');
    // The server that stopped had no time for that, so the next one tells the owner.
    const [look, events] = [
      { onlyUnread: false, after: undefined, atMost: 10 },
      createEventRepository(database),
    ];
    await vi.waitFor(async () => {
      const page = await events.list(owner.accountId, [ann, ben], look);
      expect(page?.messages).toMatchObject([
        { personId: ann, kind: 'job_failed', payload: { reason: 'app-stopped' } },
      ]);
    });
    await next.end();
  });

  it('ends together with a server that crashes, and is not done again by itself', async () => {
    const { settings, ann, ben, notes, queue, ends, stateOf } = await world();
    notes(ann).hang();
    const cutOff = await queue(ann, 'prepare');
    const waits = await queue(ann, 'update_profile');
    const server = await startServer(settings);
    await hangsFor(notes(ann));
    expect(await server.end('SIGKILL')).toEqual({ exitCode: null, signal: 'SIGKILL' });
    const before = notes(ann).processes;
    await vi.waitFor(
      () => {
        for (const { process: id } of before) expect(isRunning(id)).toBe(false);
      },
      { timeout: 10_000 },
    );

    notes(ann).goOn();
    const next = await startServer(settings);
    expect(await ends(ben, await queue(ben, 'update_profile'))).toEqual(['done']);
    // Nobody can know yet whether another process still does it. The runner gives it about 2 minutes.
    expect([await stateOf(ann, cutOff), await stateOf(ann, waits)]).toEqual(['running', 'queued']);
    expect(notes(ann).processes).toEqual(before);
    await next.end();
  });
});

describe.skipIf(isSkipped)('[job-cycle] two servers on one database', SLOW, () => {
  it('do one job for a person at a time between them', async () => {
    const { settings, ann, ben, notes, queue, ends, stateOf } = await world();
    notes(ann).hang();
    const [first, second] = [await queue(ann, 'prepare'), await queue(ann, 'prepare')];
    const servers = await Promise.all([1, 2].map(() => startServer(settings)));
    await hangsFor(notes(ann));
    // Both servers have places left, and have looked for work many times once this is done.
    for (let round = 0; round < 3; round += 1) {
      expect(await ends(ben, await queue(ben, 'update_profile'))).toEqual(['done']);
    }
    expect([await stateOf(ann, first), await stateOf(ann, second)]).toEqual(['running', 'queued']);
    // One for the details, one for the letters.
    expect(notes(ann).processes).toHaveLength(2);
    notes(ann).goOn();
    expect(await ends(ann, first, second)).toEqual(['done', 'done']);
    expect(notes(ann).processes).toHaveLength(3);
    await Promise.all(servers.map((server) => server.end()));
  });
});

describe.skipIf(isSkipped)('[isolation-rule-5] a job that may not start', SLOW, () => {
  /** One without Landlock. */
  const kernel = { answers: [{ call: 'landlock_create_ruleset', answer: 38 }] };

  it('does not start on a system that cannot limit it, and the server says why', async () => {
    const { settings, ann, notes, queue, ends } = await world();
    const server = await startServer(settings, kernel);
    expect(await ends(ann, await queue(ann, 'prepare'))).toEqual(['failed']);
    expect(notes(ann).processes).toEqual([]);
    expect(failures(server)).toEqual([expect.objectContaining({ problemCode: 'JOB-01' })]);
    await server.end();
  });

  it('starts there once somebody has accepted weaker protection', async () => {
    const { settings, ann, notes, queue, ends } = await world();
    const env = { ...settings, JOB_ISOLATION: 'weaker' };
    const server = await startServer(env, kernel);
    expect(await ends(ann, await queue(ann, 'update_profile'))).toEqual(['done']);
    expect(notes(ann).processes).toHaveLength(1);
    await server.end();
  });

  it('[upstream-version] does not start with a version that the app does not know', async () => {
    const { settings, ann, notes, queue, ends } = await world('9.9.9.post1');
    const server = await startServer(settings);
    expect(await ends(ann, await queue(ann, 'prepare'))).toEqual(['failed']);
    expect(notes(ann).processes).toEqual([]);
    expect(failures(server)).toEqual([expect.objectContaining({ problemCode: 'JOB-05' })]);
    await server.end();
  });

  it('[upstream-version] does not start when nothing is installed', async () => {
    const { settings, ann, notes, queue, ends } = await world();
    const env = { ...settings, UPSTREAM_FOLDER: emptyFolder() };
    const server = await startServer(env);
    expect(await ends(ann, await queue(ann, 'prepare'))).toEqual(['failed']);
    expect(notes(ann).processes).toEqual([]);
    expect(failures(server)).toEqual([expect.objectContaining({ problemCode: 'JOB-05' })]);
    await server.end();
  });
});

const upstreamFolder = liveUpstreamDirectory('The jobs of the server', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

describe.skipIf(isSkipped || upstreamFolder === undefined)(
  '[job-cycle] the server with the real upstream',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('has letters written that wait, and sends none', async () => {
      const { settings, ann, folderOf, queue, ends } = await world();
      const env = { ...settings, UPSTREAM_FOLDER: upstreamFolder ?? '' };
      const server = await startServer(env);
      expect(await ends(ann, await queue(ann, 'prepare'))).toEqual(['done']);
      const wrote = entriesIn(server.written.stdout).find(({ jobId }) => jobId !== undefined);
      expect(wrote).toMatchObject({ takenOut: 0, notTakenOut: 0 });
      expect(Number(wrote?.['letters'])).toBeGreaterThan(0);
      const { requests = [], waiting } = (await readUpstreamRecord(folderOf(ann))) ?? {};
      expect(waiting).toHaveLength(Number(wrote?.['letters']));
      expect(requests.filter(({ sentAt }) => sentAt !== undefined)).toEqual([]);
      await server.end();
    });
  },
);
