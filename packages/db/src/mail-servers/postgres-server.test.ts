import { asAccountId, asPersonId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { APP, seedAccounts, seedPerson } from '../test-support.js';
import { createAllowedMailServers } from './index.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];
const ROUNDS = 30;
const SEND = { host: 'mail.example.org', port: 587, use: 'sending' } as const;

/** A new database with three processes on it. */
async function withProcesses(
  isolation: string,
  run: (databases: readonly [PostgresAppDatabase, ...PostgresAppDatabase[]]) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_mail_servers_test_${String(process.pid)}`;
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
  '[outbound-urls] the list of allowed mail servers on a real Postgres server',
  { timeout: 60_000 },
  () => {
    it.each(['read committed', 'repeatable read'])(
      'has a server once, and takes it back once, when several admins press at the same moment (%s)',
      async (isolation) => {
        await withProcesses(isolation, async (databases) => {
          const [first] = databases;
          const [owner, ann] = [asAccountId('owner'), asPersonId('ann')];
          const { db, schema } = first;
          await db.insert(schema.account).values(seedAccounts([owner]));
          await db.insert(schema.person).values(seedPerson(ann, owner));
          const server = { host: SEND.host, port: SEND.port, security: 'starttls' };
          const settings = {
            username: 'somebody',
            sending: server,
            reading: { ...server, port: 993, security: 'ssl' },
          };
          const mailbox = { id: 'mailbox', personId: ann, kind: 'smtp-imap', settings };
          await db.insert(schema.mailConnection).values(mailbox);

          const lists = databases.map(createAllowedMailServers);
          let last = 0;
          for (let round = 0; round < ROUNDS; round += 1) {
            const added = await Promise.all(lists.map((list) => list.add(SEND)));
            const numbers = added.filter((number) => number !== undefined);
            expect(numbers).toHaveLength(1);
            const number = numbers[0] ?? 0;
            expect(number).toBeGreaterThan(last);
            last = number;
            for (const list of lists) expect(await list.isAllowed(SEND)).toBe(true);

            expect(await Promise.all(lists.map((list) => list.takeBack(number, 0)))).toEqual(
              lists.map(() => ({ taken: false, mailboxes: 1 })),
            );
            const taken = await Promise.all(lists.map((list) => list.takeBack(number, 1)));
            expect(taken.filter((one) => one?.taken === true)).toHaveLength(1);
            expect(taken.filter((one) => one === undefined)).toHaveLength(2);
            for (const list of lists) expect(await list.isAllowed(SEND)).toBe(false);
          }
        });
      },
    );
  },
);
