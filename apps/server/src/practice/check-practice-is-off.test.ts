import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asPracticeRound, type PracticeState } from '@unlisted/core';
import { openDatabase, type SqliteAppDatabase } from '@unlisted/db';
import { FakeClock, FakeTimers, RecordingLogger, SequentialIdGenerator } from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobAdaptersFor, openRepositories } from '../compose.js';
import { loadConfig } from '../config.js';
import { fakeRepositories } from '../fake-repositories.test-helper.js';
import { startServer, type RunningServer, type ServerParts } from '../start-server.js';
import { whatWentWrong } from '../what-went-wrong.js';
import { checkPracticeIsOff } from './check-practice-is-off.js';

/** All data is synthetic. */
const NOW = new Date('2026-12-29T01:02:03Z');
const ROUND = asPracticeRound('5b0e3a52-1c55-4d0a-9d3e-7f1a2b3c4d5e');

let folder: string;
let logger: RecordingLogger;
/** What was asked of the system that the start needs for the jobs. */
let steps: string[];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unlisted-practice-'));
  await mkdir(join(folder, 'data'));
  [logger, steps] = [new RecordingLogger(), []];
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const url = () => `sqlite:${join(folder, 'unlisted.db')}`;
const config = () => ({
  ...loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: join(folder, 'data'),
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: url(),
  }),
  // Any free one.
  port: 0,
});
const start = (open: ServerParts['openDatabase'] = openRepositories): Promise<RunningServer> =>
  startServer(config(), {
    ...jobAdaptersFor(config()),
    clock: new FakeClock(NOW),
    timers: new FakeTimers(),
    logger,
    alwaysLogger: logger,
    ids: new SequentialIdGenerator(),
    appVersion: '0.0.0-test',
    openDatabase: open,
    findJobLimits: () => {
      steps.push('looked at the limits of the jobs');
      return Promise.resolve({ kind: 'full' });
    },
    showSetupCode: () => undefined,
  });

/** Does something to the database as another program could, while the app is stopped. */
async function inDatabase<Result>(work: (db: SqliteAppDatabase['db']) => Result): Promise<Result> {
  const database = await openDatabase({
    ...{ url: url(), clock: new FakeClock(NOW), timers: new FakeTimers(), logger },
    appVersion: '0.0.0-test',
  });
  if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
  try {
    return work(database.db);
  } finally {
    await database.close();
  }
}
const rows = () => inDatabase((db) => db.all(sql`select * from practice_mode`));
const put = (side: string, since: unknown = NOW.getTime(), round: string = ROUND) =>
  inDatabase((db) => {
    db.run(sql`pragma ignore_check_constraints = on`);
    db.run(sql`insert into practice_mode values (1, ${round}, ${since}, ${side})`);
  });
/** What the last entry of the log says when a start fails, as `main.ts` writes it. */
async function failedStart(open?: ServerParts['openDatabase']): Promise<Record<string, string>> {
  const error: unknown = await start(open).then(
    async (server) => {
      await server.stop();
      return undefined;
    },
    (thrown: unknown) => thrown,
  );
  if (error === undefined) throw new Error('The server started');
  return whatWentWrong(error);
}

describe('[practice-mode] the look at the switch when the server starts', () => {
  it('finds that it is off in a new database, and the server starts and stops as always', async () => {
    for (const _each of ['the first start', 'the next one']) {
      const server = await start();
      expect((await fetch(`${server.address}/healthz`)).status).toBe(200);
      await server.stop();
      expect(await rows()).toEqual([]);
    }
    expect(JSON.stringify(logger.entries)).not.toMatch(/practice/i);
  });

  it('does not start while it is on, and says what to do', async () => {
    await put('real');
    const said = await failedStart();
    expect(said).toMatchObject({ problemCode: 'PRACTICE-01' });
    expect(said['reason']).toContain('since 2026-12-29');
    expect(said['reason']).toContain('his start sent nothing');
    expect(said['reason']).toContain('switch practice mode off');
    expect(JSON.stringify(said)).not.toContain(ROUND);
    expect(await rows()).toHaveLength(1);
  });

  it('does not start on the copy, and names the setting', async () => {
    await put('copy');
    const said = await failedStart();
    expect(said).toMatchObject({ problemCode: 'PRACTICE-03' });
    expect(said['reason']).toContain('DATABASE_URL');
    expect(said['reason']).toContain('a copy');
  });

  it.each([
    ['a round that is none', 'practice_mode.round', () => put('real', undefined, 'marker-5f1c')],
    ['a time that is none', 'practice_mode.since', () => put('real', 'marker-5f1c')],
    ['another word', 'practice_mode.side', () => put('marker-5f1c')],
  ])('does not start with %s, and repeats nothing of it', async (_what, place, damage) => {
    await damage();
    const said = await failedStart();
    expect(said).toMatchObject({ problemCode: 'PRACTICE-02' });
    expect(said['reason']).toContain(place);
    expect(said['reason']).toContain('his start sent nothing');
    expect(JSON.stringify([said, logger.entries])).not.toContain('marker-5f1c');
  });

  it('does not start when the table is gone', async () => {
    await inDatabase((db) => db.run(sql`drop table practice_mode`));
    expect(await failedStart()).toMatchObject({
      problemCode: 'PRACTICE-02',
      error: 'SqliteQueryError',
      code: 'SQLITE_ERROR',
      reason: expect.stringContaining('cannot tell') as string,
    });
  });

  it('comes before everything else, and the database is closed afterwards', async () => {
    let closed = 0;
    const state: PracticeState = { is: 'on', round: ROUND, since: NOW };
    const open = () =>
      Promise.resolve({
        ...fakeRepositories(() => {
          closed += 1;
          return Promise.resolve();
        }),
        practice: { read: () => Promise.resolve(state) },
      });
    expect(await failedStart(open)).toMatchObject({ problemCode: 'PRACTICE-01' });
    expect(closed).toBe(1);
    expect(steps).toEqual([]);
    expect(await readdir(join(folder, 'data'))).toEqual([]);
    expect(existsSync(join(folder, 'unlisted.db'))).toBe(false);
  });

  it('shows nothing of an error that is not the app’s own', async () => {
    const lost = Object.assign(new Error('marker-5f1c'), { code: 'ECONNRESET' });
    const error: unknown = await checkPracticeIsOff({ read: () => Promise.reject(lost) }).catch(
      (thrown: unknown) => thrown,
    );
    expect(whatWentWrong(error)).toMatchObject({ problemCode: 'PRACTICE-02', code: 'ECONNRESET' });
    expect(JSON.stringify(whatWentWrong(error))).not.toContain('marker-5f1c');
  });
});
