import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createSessionRepository } from '../sessions/index.js';
import { openSqlite } from '../sqlite.js';
import { APP, withTempFolder } from '../test-support.js';
import { createAccountRepository } from './index.js';
import { ann, entry, local, passwordChange } from './test-support.js';

const ROUNDS = 60;

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('[own-password] take one of two changes at once, and leave one session', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await openSqlite({ ...APP, path });
      const accounts = createAccountRepository(database, APP.clock);
      const sessions = createSessionRepository(database, APP.clock);
      await accounts.addLocal(local(ann), entry());
      const child = fork(
        fileURLToPath(new URL('./password-in-own-process.ts', import.meta.url)),
        [path],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      try {
        expect(await once(child, 'message')).toEqual(['ready', undefined]);
        for (let round = 0; round < ROUNDS; round += 1) {
          // A short one each time, so that nothing grows.
          const old = `hash-${String(round)}`;
          await accounts.setPassword(ann, old, entry());
          const answered = once(child, 'message');
          child.send(old);
          const until = performance.now() + (round % 12) / 4;
          while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
          const here = await accounts.changePassword(passwordChange(old, `${old}-here`));
          const [there] = (await answered) as [unknown];
          expect(there).toBe(!here);
          const winner = here ? 'here' : 'there';
          expect(await accounts.findLogin('ann@example.org')).toMatchObject({
            passwordHash: `${old}-${winner}`,
          });
          expect(await database.db.$count(database.schema.session)).toBe(1);
          expect(await sessions.find(`${old}-${winner}`)).toMatchObject({ accountId: ann });
        }
      } finally {
        child.kill();
        await database.close();
      }
    });
  });
});
