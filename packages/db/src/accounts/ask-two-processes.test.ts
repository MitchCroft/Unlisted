import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openSqlite } from '../sqlite.js';
import { APP, withTempFolder } from '../test-support.js';
import {
  fromService,
  processOn,
  signInAgo,
  storedAbout,
  type Used,
} from './asking-test-support.js';

const MINUTE = 60_000;

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('[service-sessions] two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('ask the service once about a session that both use at the same moment', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await openSqlite({ ...APP, path });
      const child = fork(
        fileURLToPath(new URL('./ask-in-own-process.ts', import.meta.url)),
        [path],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      try {
        expect(await once(child, 'message')).toEqual(['ready', undefined]);
        const { service, use } = processOn(database);
        // Somebody else is an admin all the time, so that nobody is the last one.
        await service.accountFor(fromService('other', ['admins']));
        for (let round = 0; round < 40; round += 1) {
          const name = `person-${String(round)}`;
          // With the older one nobody gets in without an answer, so both wait for it.
          const needsAnswer = round % 2 === 0;
          await signInAgo(database, name, (needsAnswer ? 120 : 20) * MINUTE);
          const groups = round % 4 < 2 ? ['users'] : ['admins'];
          const answered = once(child, 'message') as Promise<[Used]>;
          child.send([name, groups]);
          const until = performance.now() + (round % 12) / 4;
          while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
          const here = await use(name, groups);
          const [there] = await answered;
          expect([...here.asked, ...there.asked]).toEqual([name]);
          expect([...here.problems, ...there.problems]).toEqual([]);
          const role = groups[0] === 'users' ? 'user' : 'admin';
          if (needsAnswer) expect([here.role, there.role]).toEqual([role, role]);
          expect(await storedAbout(database, name)).toEqual({
            token: `${name}-next`,
            isAnswered: true,
          });
          const now = await use(name, groups);
          expect(now).toEqual({ role, asked: [], problems: [] });
        }
      } finally {
        child.kill();
        await database.close();
      }
    });
  });
});
