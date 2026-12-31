import { randomUUID } from 'node:crypto';
import { asAccountId, asPersonId, CredentialStore, Secret } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { APP, seedAccounts, seedPerson } from '../test-support.js';
import { credentialRepositoryFor } from './index.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];
const ROUNDS = 40;

/** A new database with three processes on it. */
async function withProcesses(
  isolation: string,
  run: (databases: readonly [PostgresAppDatabase, ...PostgresAppDatabase[]]) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_credentials_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const connections: ReturnType<typeof connectPostgres>[] = [];
  const open = (): Promise<PostgresAppDatabase> => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    connections.push(connection);
    const backup = (): Promise<void> => Promise.resolve();
    const migrationsFolder = migrationsFolderFor('postgres');
    return preparePostgres(connection, { ...APP, migrationsFolder, backup });
  };
  try {
    await run([await open(), await open(), await open()]);
  } finally {
    await Promise.all(connections.map((connection) => connection.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

// The limit is for a machine that is busy with others.
describe.skipIf(serverUrl === undefined)(
  '[mail-connection] real Postgres server',
  { timeout: 60_000 },
  () => {
    it.each(['read committed', 'repeatable read'])(
      'leaves a person with one mailbox when several are saved at the same moment (%s)',
      async (isolation) => {
        await withProcesses(isolation, async (databases) => {
          const [{ db, schema }] = databases;
          const owner = asAccountId(randomUUID());
          await db.insert(schema.account).values(seedAccounts([owner]));
          const stores = databases.map((database) => {
            const repository = credentialRepositoryFor(database);
            const box = { seal: (text: string) => `sealed:${text}`, open: (text: string) => text };
            return {
              repository,
              store: new CredentialStore(repository, box, { newId: randomUUID }),
            };
          });
          const left: number[] = [];
          for (let round = 0; round < ROUNDS; round += 1) {
            const personId = asPersonId(randomUUID());
            await db.insert(schema.person).values(seedPerson(personId, owner));
            const saved = await Promise.all(
              [...stores, ...stores].map(({ store }, index) =>
                store.saveOnlyMailbox({
                  ...{ personId, kind: 'smtp-imap', preset: undefined },
                  settings: { username: `number-${String(index)}@example.org` },
                  secret: new Secret(`password-${String(index)}`),
                }),
              ),
            );
            expect(saved.filter(({ isNew }) => isNew).length).toBeGreaterThan(0);
            const [first] = stores;
            const mailboxes = (await first?.repository.listMailConnections(personId)) ?? [];
            left.push(mailboxes.length);
            // The password is the one that came with these settings.
            for (const { sealedSecret, settings } of mailboxes) {
              const number = /number-(\d)/.exec(String(settings['username']))?.[1] ?? 'none';
              expect(sealedSecret).toBe(`sealed:password-${number}`);
            }
          }
          expect(left).toEqual(left.map(() => 1));
          expect(left).toHaveLength(ROUNDS);
        });
      },
    );
  },
);
