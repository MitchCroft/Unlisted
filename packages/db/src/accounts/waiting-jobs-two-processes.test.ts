import { fork } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../open-database.js';
import { APP, withTempFolder } from '../test-support.js';
import { claimedWhileSwitchedOff } from './waiting-jobs-test-support.js';

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('[admin-role] two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('either run a job or end it, when its account is switched off as it is taken up', async () => {
    expect.hasAssertions();
    await withTempFolder(async (folder) => {
      const url = `sqlite:${join(folder, 'unlisted.db')}`;
      const database = await openDatabase({ ...APP, url, logger: new RecordingLogger() });
      try {
        await claimedWhileSwitchedOff(
          database,
          fork(fileURLToPath(new URL('./claim-in-own-process.ts', import.meta.url)), [url], {
            execArgv: ['--import', 'tsx'],
            stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
          }),
        );
      } finally {
        await database.close();
      }
    });
  });
});
