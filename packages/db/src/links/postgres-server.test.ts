import { randomUUID } from 'node:crypto';
import {
  asAccountId,
  type AccountId,
  type AccountRepository,
  type LinkChange,
  type LinkRefusal,
  type LinkRepository,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createAccountRepository } from '../accounts/index.js';
import { PASSWORD_ONLY, ann, ben, cas, entry, local } from '../accounts/test-support.js';
import { connectPostgres, preparePostgres } from '../postgres.js';
import { APP } from '../test-support.js';
import { createLinkRepository, linkRepositoryWith } from './index.js';
import { TEST_CHANGES, type TestChange, type TestRefusal } from './test-change.js';
import { newLink, usesOnce } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

interface App {
  readonly accounts: AccountRepository;
  readonly links: LinkRepository<TestChange, TestRefusal>;
  /** What the app itself does with a link. */
  readonly ownLinks: LinkRepository<LinkChange, LinkRefusal>;
}

/** A new database with two processes on it, each with connections of its own. It is gone afterwards. */
async function withProcesses(
  isolation: string,
  run: (one: App, two: App) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_links_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = async () => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    // As behind a pooler that does not let the app set the level of its connections.
    const { $client: pool } = connection.db as typeof connection.db & { readonly $client: pg.Pool };
    pool.on('connect', (client) => {
      void client.query(`SET default_transaction_isolation = '${isolation}'`);
    });
    const database = await preparePostgres(connection, APP);
    return {
      database,
      accounts: createAccountRepository(database, APP.clock),
      links: linkRepositoryWith(database, APP.clock, TEST_CHANGES),
      ownLinks: createLinkRepository(database, APP.clock),
    };
  };
  try {
    const [one, two] = [await open(), await open()];
    try {
      await one.accounts.addLocal(local(ann, { role: 'admin' }), entry());
      await one.accounts.addLocal(local(ben), entry());
      await one.accounts.addLocal(local(cas, { role: 'admin' }), entry());
      await run(one, two);
    } finally {
      await Promise.all([one.database.close(), two.database.close()]);
    }
  } finally {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

const rounds = Array.from({ length: 40 }, (_, round) => `hash-${String(round)}`);
const NONE = { links: [], damaged: [] };
const byAdmin = ({ isMakerAdmin }: { readonly isMakerAdmin: boolean }) =>
  isMakerAdmin ? undefined : 'not-allowed';
const nameOf = async ({ accounts }: App, id: AccountId) => (await accounts.find(id))?.displayName;

// A connection can have a stricter level than the first one, so each step asks for the one that it needs.
describe
  .skipIf(serverUrl === undefined)
  .each(['read committed', 'repeatable read', 'serializable'])(
  '[links] real Postgres server (%s)',
  { timeout: 60_000 },
  (isolation) => {
    it('lets one of many uses through, and only that one changes anything', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const hash of rounds) {
          await one.links.add(newLink(hash), entry(), () => undefined);
          const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter) => `${letter} of ${hash}`);
          const answers = await Promise.all(
            names.map((name, index) => usesOnce((index % 2 ? one : two).links, hash, name)),
          );
          expect(answers.toSorted()).toEqual([...(Array(5).fill('over') as string[]), 'used']);
          expect(await nameOf(two, ben)).toBe(names[answers.indexOf('used')]);
          expect(await one.links.list()).toEqual(NONE);
        }
      });
    });

    it('leaves no link of an admin who is disabled while it is made', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const hash of rounds) {
          const [refused, disabled] = await Promise.all([
            one.links.add(newLink(hash), entry(), byAdmin),
            two.accounts.disable(ann, PASSWORD_ONLY, entry()),
          ]);
          expect([undefined, 'not-allowed']).toContain(refused);
          expect(disabled).toBe('changed');
          expect(await one.links.list()).toEqual(NONE);
          await two.accounts.enable(ann, entry());
        }
      });
    });

    it('keeps one of two new links for the same', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const hash of rounds) {
          await Promise.all([
            one.links.add(newLink(`${hash}-a`), entry(), byAdmin),
            two.links.add(newLink(`${hash}-b`), entry(), byAdmin),
          ]);
          expect((await one.links.list()).links).toHaveLength(1);
        }
      });
    });

    it('[invitation] makes one account when an admin adds the same address at the same moment', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const hash of rounds) {
          const email = `${hash}@example.org`;
          const invited = { purpose: 'invitation', accountId: undefined, email } as const;
          await one.ownLinks.add(newLink(hash, invited), entry(), byAdmin);
          const [byLink, byHand] = [asAccountId(randomUUID()), asAccountId(randomUUID())];
          const [used, added] = await Promise.all([
            one.ownLinks.use(hash, ({ link }) => ({
              change: {
                ...{ kind: 'add-account', accountId: byLink, displayName: 'Kim Example', email },
                ...{ loginName: email, passwordHash: 'hash', addressKnownBy: 'admin' },
              },
              entry: entry(undefined, {
                action: 'link-used',
                details: { link: link.id, account: byLink, purpose: 'invitation' },
              }),
            })),
            two.accounts.addLocal(local(byHand, { email, loginName: email }), entry()),
          ]);
          const there = [await one.accounts.find(byLink), await one.accounts.find(byHand)];
          expect(there.filter((account) => account !== undefined)).toHaveLength(1);
          expect(there[0] === undefined).toBe(added === 'added');
          // The link is still there if it did nothing.
          const left = (await one.ownLinks.list()).links.filter(({ link }) => link.email === email);
          expect(left).toHaveLength(there[0] === undefined ? 1 : 0);
          expect(JSON.stringify(used)).toContain(there[0] === undefined ? 'refused' : 'used');
        }
      });
    });

    it('uses a link before its account gets a new password, or not at all', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const hash of rounds) {
          await one.links.add(newLink(hash), entry(), byAdmin);
          const [used] = await Promise.all([
            usesOnce(one.links, hash, hash),
            two.accounts.setPassword(ben, `${hash}-new`, entry()),
          ]);
          expect(await one.links.list()).toEqual(NONE);
          expect((await nameOf(two, ben)) === hash).toBe(used === 'used');
        }
      });
    });
  },
);
