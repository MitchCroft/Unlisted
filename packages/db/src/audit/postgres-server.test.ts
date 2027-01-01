import { cp } from 'node:fs/promises';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { connectPostgres, preparePostgres } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import { APP, keepFirstMigrations, readJournal, withTempFolder } from '../test-support.js';
import { readAll } from './audit-pages-contract.js';
import { START, ann, entry, idOf } from './audit-repository-contract.js';
import { createAuditRepository } from './index.js';
import { PostgresAuditRepository } from './postgres-audit-repository.js';
import { acceptedChanges, insertEntry, run, type TestDatabase } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests is one version,
 * with one session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];
const { entries: shipped } = await readJournal(migrationsFolderFor('postgres'));
const DAY_MS = 24 * 60 * 60 * 1000;

/** A new database that is gone afterwards. `open` starts another process on it. */
async function withServerDatabase(
  use: (
    open: (migrationsFolder?: string) => Promise<TestDatabase>,
    address: string,
  ) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_audit_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const opened: { readonly close: () => Promise<void> }[] = [];
  try {
    await use(async (migrationsFolder = migrationsFolderFor('postgres')) => {
      const connection = connectPostgres(url.href, new RecordingLogger());
      opened.push(connection);
      const backup = (): Promise<void> => Promise.resolve();
      const options = { ...APP, migrationsFolder, backup };
      return (await preparePostgres(connection, options)) as unknown as TestDatabase;
    }, url.href);
  } finally {
    await Promise.all(opened.map((connection) => connection.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

describe.skipIf(serverUrl === undefined)(
  '[audit-trail] real Postgres server',
  { timeout: 60_000 },
  () => {
    it.each(shipped.map((_, index) => index + 1))(
      '[migrations] keeps an entry from version %i, and refuses to change it after the upgrade',
      async (version) => {
        await withTempFolder(async (older) => {
          await cp(migrationsFolderFor('postgres'), older, { recursive: true });
          await keepFirstMigrations(older, version);
          await withServerDatabase(async (open) => {
            const read = 'select * from audit_event';
            const first = await open(older);
            await run(first, insertEntry('postgres'));
            const before = await run(first, read);
            const database = await open();
            expect(before).toHaveLength(1);
            expect(await run(database, read)).toEqual(before);
            expect(await acceptedChanges(database)).toEqual([]);
            await run(database, 'delete from audit_event');
            expect(await run(database, read)).toEqual([]);
          });
        });
      },
    );

    it('gives each of 1,000 entries once in pages while another process writes', async () => {
      await withServerDatabase(async (open) => {
        const [clock, later] = [new FakeClock(START), new FakeClock(START)];
        later.advanceMs(DAY_MS);
        const reader = createAuditRepository(await open(), clock);
        const writer = createAuditRepository(await open(), later);
        for (let each = 0; each < 1_000; each += 1) {
          if (each % 100 === 0) clock.advanceMs(1);
          await reader.add(entry(`one-${String(each)}`));
        }
        const reading = new AbortController();
        const first = await reader.page({ person: ann }, 50);
        const writing = (async () => {
          let count = 0;
          for (; !reading.signal.aborted; count += 1)
            await writer.add(entry(`new-${String(count)}`));
          return count;
        })();
        const lines = [...(first?.lines ?? [])];
        for (let after = first?.next; after !== undefined;) {
          const page = await reader.page({ person: ann }, 50, after);
          lines.push(...(page?.lines ?? []));
          after = page?.next;
        }
        reading.abort();
        const written = await writing;

        expect(written).toBeGreaterThan(0);
        const ids = lines.map((line) => (line.kind === 'entry' ? line.entry.id : undefined));
        const all = [...Array(1_000).keys()].map((each) => idOf(`one-${String(each)}`));
        expect(ids.toSorted()).toEqual(all.toSorted());
        const again = await readAll(reader, { person: ann }, 50);
        expect(again.flatMap((page) => page.lines)).toHaveLength(1_000 + written);
      });
    });

    // Each connection of the app asks for the usual level, but a pooler can refuse that
    // (`postgres-isolation.ts`). Then a stricter one of the server stays, with which two that remove the
    // same rows would fail. So these connections are made without that question.
    it.each(['read committed', 'repeatable read', 'serializable'])(
      'removes each old entry once when two processes look at the same moment (%s)',
      async (isolation) => {
        await withServerDatabase(async (open, address) => {
          await open();
          const clock = new FakeClock(START);
          const options = `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}`;
          const clients = [1, 2, 3].map(
            () => new pg.Client({ connectionString: address, options }),
          );
          const [one, two, writer] = clients.map(
            (client) => new PostgresAuditRepository(drizzle(client, { schema }), clock),
          );
          if (!one || !two || !writer) throw new Error('Expected three connections');
          try {
            for (const client of clients) {
              await client.connect();
              const { rows } = await client.query('show transaction_isolation');
              expect(rows).toEqual([{ transaction_isolation: isolation }]);
            }
            for (let round = 0; round < 20; round += 1) {
              for (let day = 0; day < 20; day += 1) {
                await writer.add(entry(`${String(round)}-${String(day)}`));
                clock.advanceMs(DAY_MS);
              }
              const before = (await one.list(ann)).entries.length;
              const [byOne, byTwo] = await Promise.all([
                one.removeOlderThan(7),
                two.removeOlderThan(7),
                writer.add(entry(`${String(round)}-added`)),
              ]);
              expect(byOne + byTwo).toBeGreaterThan(0);
              expect((await two.list(ann)).entries).toHaveLength(before - byOne - byTwo + 1);
            }
          } finally {
            await Promise.all(clients.map((client) => client.end()));
          }
        });
      },
    );
  },
);
