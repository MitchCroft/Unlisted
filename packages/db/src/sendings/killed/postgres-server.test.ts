import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import { sendingAtEachStep } from '../../../../testing/src/server-process/sending-at-each-step.test-helper.js';

/**
 * Opt-in, as `../../postgres-server.test.ts` says. The same with a file of SQLite is in
 * `packages/testing/src/server-process/killed-while-sending.test.ts`.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];
const ENTRY = fileURLToPath(
  new URL(
    '../../../../testing/src/server-process/sending-in-own-process.test-helper.ts',
    import.meta.url,
  ),
);

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

describe.skipIf(serverUrl === undefined)('[review-approve] real Postgres server', () => {
  it('never lets a letter go twice when the app is killed in the middle of a send', async () => {
    const admin = new pg.Pool({ connectionString: serverUrl });
    undo.push(() => admin.end());
    let made = 0;
    const { results, steps } = await sendingAtEachStep('SIGKILL', {
      // The test with SQLite has them all. Here it is about what this database keeps.
      every: 3,
      folderFor: () => {
        const folder = mkdtempSync(join(tmpdir(), 'unlisted-killed-'));
        undo.push(() => {
          rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
        });
        return folder;
      },
      databaseFor: async () => {
        made += 1;
        const name = `unlisted_killed_test_${String(process.pid)}_${String(made)}`;
        await admin.query(`CREATE DATABASE ${name}`);
        undo.push(() => admin.query(`DROP DATABASE ${name} WITH (FORCE)`));
        const url = new URL(serverUrl ?? '');
        url.pathname = name;
        return url.href;
      },
      start: (given) => {
        const child = fork(ENTRY, [JSON.stringify(given)], {
          execArgv: ['--import', 'tsx'],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env: { PATH: process.env['PATH'] },
        });
        undo.push(() => child.kill('SIGKILL'));
        return child;
      },
    });
    expect(steps).toBeGreaterThan(30);
    expect(results.size).toBeGreaterThan(3);
  }, 300_000);
});
