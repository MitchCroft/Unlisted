import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  connectPglite,
  keepFirstMigrations,
  readJournal,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createRequestRepository } from './index.js';
import { CONTRACT_PEOPLE, ann, storedOf } from './request-repository-contract.js';
import { seedPeople } from './test-support.js';

/** Opens the same database each time, with the migrations of this version of the app or an older one. */
type Open = (migrationsFolder?: string) => Promise<SqliteAppDatabase>;
const server = sharedPostgres();
const sqliteIn = (folder: string): Promise<Open> =>
  Promise.resolve((migrationsFolder = migrationsFolderFor('sqlite')) =>
    openSqlite({ path: join(folder, 'unlisted.db'), ...APP, migrationsFolder }),
  );
async function postgresIn(): Promise<Open> {
  const client = await server();
  return async (migrationsFolder = migrationsFolderFor('postgres')) => {
    const options = { ...APP, migrationsFolder, backup: () => Promise.resolve() };
    return (await preparePostgres(connectPglite(client), options)) as unknown as SqliteAppDatabase;
  };
}
async function run(database: SqliteAppDatabase, dialect: Dialect, statement: SQL): Promise<void> {
  if (dialect === 'sqlite') database.db.run(statement);
  else await (database.db as unknown as PostgresDatabase).execute(statement);
}

const { entries } = await readJournal(migrationsFolderFor('sqlite'));
const ADDED = entries.findIndex(({ tag }) => tag.endsWith('_letters_not_sent'));
/** Of this reference, time and history, as `stored-requests.test.ts` has it. */
const CHECKSUM = '4x6opBidQ_70U8hNa_oCelOQ1CdInMaiiBQNEmvKEXg';
const LOG = JSON.stringify(['Letter written.', 'Please delete my data.']);

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)(
  '[migrations] [sent-log] requests from before a letter could be known as not sent, on %s',
  (dialect, databaseIn) => {
    it('are all there after an upgrade, say nothing of it, and keep it from then on', async () => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, ADDED);
        const openIt = await databaseIn(folder);
        const first = await openIt(older);
        await seedPeople(first, CONTRACT_PEOPLE);
        await run(
          first,
          dialect,
          sql`insert into request_view (person_id, request_ref, broker_name, state, sent_at, log, checksum)
          values (${ann}, 'alpha', 'Broker alpha', 'sent', ${dialect === 'sqlite' ? 0 : sql`to_timestamp(0)`}, ${LOG}, ${CHECKSUM})`,
        );
        await first.close();

        const second = await openIt();
        const before = await storedOf(createRequestRepository(second), ann);
        expect(before).toMatchObject({ requests: [{ ref: 'alpha' }], damaged: { requests: [] } });
        const [request] = before.requests;
        if (request === undefined) throw new Error('No request');
        expect(request).not.toHaveProperty('notSent');
        const notSent = {
          ...{ line: 1, at: new Date('2026-12-20T09:00:00.000Z') },
          letter: { to: 'new@alpha.example.org', subject: 'Größe 😀', text: 'Dear\nalpha' },
        };
        const changes = {
          ...{ readAt: new Date(1_000), readFrom: undefined, removed: [], waiting: [], sent: [] },
          changed: [{ ...request, notSent }],
        };
        const repository = createRequestRepository(second);
        expect(await repository.save(ann, before.version, changes)).toBe(true);
        await second.close();

        const third = await openIt();
        try {
          const found = await createRequestRepository(third).find(ann, request.ref);
          expect(found?.request).toStrictEqual({ ...request, notSent });
        } finally {
          await third.close();
        }
      });
    });
  },
);
