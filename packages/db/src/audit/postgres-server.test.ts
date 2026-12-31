import { cp } from 'node:fs/promises';
import type { AuditRepository } from '@unlisted/core';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { connectPostgres, preparePostgres } from '../postgres.js';
import { APP, keepFirstMigrations, readJournal, withTempFolder } from '../test-support.js';
import { START, ann, entry } from './audit-repository-contract.js';
import { createAuditRepository } from './index.js';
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
  use: (open: (migrationsFolder?: string) => Promise<TestDatabase>) => Promise<void>,
  isolation = 'read committed',
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_audit_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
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
    });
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

    // An operator can choose a stricter level, with which two that remove the same rows would fail.
    it.each(['read committed', 'repeatable read', 'serializable'])(
      'removes each old entry once when two processes look at the same moment (%s)',
      async (isolation) => {
        await withServerDatabase(async (open) => {
          const clock = new FakeClock(START);
          const start = async (): Promise<AuditRepository> =>
            createAuditRepository(await open(), clock);
          const [one, two] = [await start(), await start()];
          for (let round = 0; round < 20; round += 1) {
            for (let day = 0; day < 20; day += 1) {
              await one.add(entry(`${String(round)}-${String(day)}`));
              clock.advanceMs(DAY_MS);
            }
            const before = (await one.list(ann)).entries.length;
            const [byOne, byTwo] = await Promise.all([
              one.removeOlderThan(7),
              two.removeOlderThan(7),
              two.add(entry(`${String(round)}-added`)),
            ]);
            expect(byOne + byTwo).toBeGreaterThan(0);
            expect((await two.list(ann)).entries).toHaveLength(before - byOne - byTwo + 1);
          }
        }, isolation);
      },
    );
  },
);
