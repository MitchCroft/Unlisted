import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JobId } from '@unlisted/core';
import { afterEach, describe, expect, it } from 'vitest';
import { preparePostgres } from '../postgres.js';
import { openSqlite } from '../sqlite.js';
import { APP, connectPglite, sharedPostgres, withTempFolder } from '../test-support.js';
import { createJobRepository } from './index.js';
import {
  ann,
  ben,
  inOrder,
  runTogether,
  runnerOn,
  seedPeople,
  stateOf,
  waitingJob,
} from './test-support.js';

const emptyPostgres = sharedPostgres();

describe('[isolation-rule-4] two runners on one database', () => {
  const expected = { overlaps: 0, states: new Set(['done']) };

  it('never run two jobs of a person at once on SQLite, each with a connection of its own', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const databases = [await openSqlite({ path, ...APP }), await openSqlite({ path, ...APP })];
      try {
        for (const database of databases.slice(0, 1)) await seedPeople(database);
        const seen = await runTogether(databases, 10);
        expect(seen).toMatchObject(expected);
        expect(seen.atOnce).toBeGreaterThan(1);
        expect(inOrder(seen, 10)).toBe(true);
      } finally {
        for (const database of databases) await database.close();
      }
    });
  });

  // The in-process Postgres has one session. Real connections are in `postgres-server.test.ts`.
  it('never run two jobs of a person at once on Postgres', async () => {
    const client = await emptyPostgres();
    const databases = [
      await preparePostgres(connectPglite(client), APP),
      await preparePostgres(connectPglite(client), APP),
    ];
    for (const database of databases.slice(0, 1)) await seedPeople(database);
    const seen = await runTogether(databases, 10);
    expect(seen).toMatchObject(expected);
    expect(seen.atOnce).toBeGreaterThan(1);
    expect(inOrder(seen, 10)).toBe(true);
  });
});

describe('[isolation-rule-4] two processes of the app on one database', () => {
  let child: ChildProcess | undefined;

  afterEach(() => {
    child?.kill('SIGKILL');
    child = undefined;
  });

  /** Long enough for a busy machine: the other process has 8 of these to give a sign of life. */
  const beatEveryMs = 250;

  it(
    'a second one leaves the job of the first alone, and marks it as failed after a crash',
    { timeout: 60_000 },
    async () => {
      await withTempFolder(async (folder) => {
        const path = join(folder, 'unlisted.db');
        const database = await openSqlite({ path, ...APP });
        await seedPeople(database);
        const repository = createJobRepository(database);
        await repository.add(waitingJob('job-1', ann));
        await repository.add(waitingJob('job-2', ann));

        child = fork(
          fileURLToPath(new URL('./run-jobs-in-own-process.ts', import.meta.url)),
          [path, String(beatEveryMs)],
          { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
        );
        expect(await once(child, 'message')).toEqual(['job-1', undefined]);

        const here: JobId[] = [];
        const runner = runnerOn(
          database,
          {
            run: ({ id }) => {
              here.push(id);
              return Promise.resolve({ outcome: 'done' });
            },
          },
          { pollEveryMs: 20, beatEveryMs },
        );
        runner.start();
        // Other people are served in the meantime. The wait is longer than the time to give up on.
        await repository.add(waitingJob('job-3', ben));
        await new Promise((resolve) => setTimeout(resolve, beatEveryMs * 12));
        expect(here).toEqual(['job-3']);
        expect(await stateOf(repository, ann, 'job-1')).toBe('running');

        const gone = once(child, 'exit');
        child.kill('SIGKILL');
        await gone;
        await expect.poll(() => here, { timeout: 20_000 }).toEqual(['job-3', 'job-2']);
        await expect.poll(() => stateOf(repository, ann, 'job-2')).toBe('done');
        expect(await stateOf(repository, ann, 'job-1')).toBe('failed');
        expect(await runner.stop()).toBe(true);
        await database.close();
      });
    },
  );
});
