import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createAccountRepository } from '../accounts/index.js';
import { ann, entry, local, session } from '../accounts/test-support.js';
import { openSqlite } from '../sqlite.js';
import { APP, withTempFolder } from '../test-support.js';
import { createSessionRepository } from './index.js';

/** The same on a real Postgres server is in `../accounts/postgres-server.test.ts`. */
describe('[sessions] two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('leave 20 sessions of an account that signs in with both at once', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const clock = { now: () => new Date() };
      const database = await openSqlite({ ...APP, path });
      const times = 200;
      const child = fork(
        fileURLToPath(new URL('./sign-in-in-own-process.ts', import.meta.url)),
        [path, String(times)],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      try {
        await createAccountRepository(database, clock).addLocal(local(ann), entry());
        const sessions = createSessionRepository(database, clock);
        expect(await once(child, 'message')).toEqual(['ready', undefined]);
        const there = once(child, 'message');
        child.send('go');
        const most = { here: 0, stored: 0 };
        for (let count = 0; count < times; count += 1) {
          if (await sessions.add(session(`here-${String(count)}`, ann), entry())) most.here += 1;
          most.stored = Math.max(most.stored, await database.db.$count(database.schema.session));
          // So that the other one gets its turns, and its answer can come.
          await new Promise((resolve) => setImmediate(resolve));
        }
        expect(await there).toEqual([times, undefined]);
        expect(most).toEqual({ here: times, stored: 20 });
        expect(await database.db.$count(database.schema.session)).toBe(20);
      } finally {
        child.kill();
        await database.close();
      }
    });
  });
});
