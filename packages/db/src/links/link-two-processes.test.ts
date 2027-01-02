import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createAccountRepository } from '../accounts/index.js';
import { ann, ben, cas, entry, local } from '../accounts/test-support.js';
import { openSqlite } from '../sqlite.js';
import { APP, withTempFolder } from '../test-support.js';
import { createLinkRepository, linkRepositoryWith } from './index.js';
import { TEST_CHANGES } from './test-change.js';
import { hashIn, newLink, passwordLinksOn, usesOnce } from './test-support.js';

const ROUNDS = 60;

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('[links] two processes on one SQLite file', { timeout: 60_000 }, () => {
  /** With another process on the same database, which does what it is sent a little earlier or later. */
  async function withOther(
    run: (parts: {
      readonly accounts: ReturnType<typeof createAccountRepository>;
      readonly links: ReturnType<typeof repositoryOn>;
      readonly passwordLinks: ReturnType<typeof passwordLinksOn>;
      /** Sends it, waits a moment that depends on the round, and gives what both came to. */
      readonly both: <Here>(
        message: string,
        round: number,
        here: () => Promise<Here>,
      ) => Promise<readonly [Here, unknown]>;
    }) => Promise<void>,
  ): Promise<void> {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await openSqlite({ ...APP, path });
      const accounts = createAccountRepository(database, APP.clock);
      await accounts.addLocal(local(ann, { role: 'admin' }), entry());
      await accounts.addLocal(local(ben), entry());
      await accounts.addLocal(local(cas, { role: 'admin' }), entry());
      const child = fork(
        fileURLToPath(new URL('./link-in-own-process.ts', import.meta.url)),
        [path],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      try {
        expect(await once(child, 'message')).toEqual(['ready', undefined]);
        await run({
          accounts,
          links: repositoryOn(database),
          passwordLinks: passwordLinksOn(createLinkRepository(database, APP.clock), APP.clock),
          async both(message, round, here) {
            const answered = once(child, 'message');
            child.send(message);
            const until = performance.now() + (round % 12) / 4;
            while (performance.now() < until) await new Promise((next) => setImmediate(next));
            const mine = await here();
            const [theirs] = (await answered) as [unknown];
            return [mine, theirs];
          },
        });
      } finally {
        child.kill();
        await database.close();
      }
    });
  }
  const repositoryOn = (database: Awaited<ReturnType<typeof openSqlite>>) =>
    linkRepositoryWith(database, APP.clock, TEST_CHANGES);

  it('let one of two uses through, and only that one changes anything', async () => {
    await withOther(async ({ accounts, links, both }) => {
      const winners = new Set<unknown>();
      for (let round = 0; round < ROUNDS; round += 1) {
        const hash = `hash-${String(round)}`;
        await links.add(newLink(hash), entry(), () => undefined);
        const answers = await both(hash, round, () => usesOnce(links, hash, 'here'));
        expect(answers.toSorted()).toEqual(['over', 'used']);
        const winner = answers[0] === 'used' ? 'here' : 'there';
        winners.add(winner);
        expect(await accounts.find(ben)).toMatchObject({ displayName: winner });
        expect(await links.list()).toEqual({ links: [], damaged: [] });
      }
      // To see that they met at all.
      expect(winners.size).toBe(2);
    });
  });

  it('leave no link of an admin who is disabled while it is made', async () => {
    await withOther(async ({ accounts, links, both }) => {
      const made = new Set<unknown>();
      for (let round = 0; round < ROUNDS; round += 1) {
        const [refused, disabled] = await both('disables', round, () =>
          links.add(newLink(`hash-${String(round)}`), entry(), ({ isMakerAdmin }) =>
            isMakerAdmin ? undefined : 'not-allowed',
          ),
        );
        made.add(refused);
        expect(disabled).toBe('changed');
        // It was made before that and ended with it, or it was not made.
        expect(await links.list()).toEqual({ links: [], damaged: [] });
        await accounts.enable(ann, entry());
      }
      // To see that each of them was first at times.
      expect(made).toEqual(new Set([undefined, 'not-allowed']));
    });
  });

  it('[reset-link] set one new password with one link', async () => {
    await withOther(async ({ accounts, passwordLinks, both }) => {
      const winners = new Set<unknown>();
      for (let round = 0; round < ROUNDS; round += 1) {
        const token = await passwordLinks.make();
        const mine = `a long password ${String(round)}`;
        const answers = await both(`token ${token}`, round, () => passwordLinks.use(token, mine));
        expect(answers.toSorted()).toEqual(['link-over', 'used']);
        const winner = answers[0] === 'used' ? mine : 'a long password from there';
        winners.add(answers[0]);
        expect((await accounts.findLogin('ben@example.org'))?.passwordHash).toBe(hashIn(winner));
      }
      // To see that they met at all.
      expect(winners.size).toBe(2);
    });
  });
});
