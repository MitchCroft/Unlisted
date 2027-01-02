import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type SQL } from 'drizzle-orm';
import type { KnownRequest } from '@unlisted/core';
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
  seedOldAccounts,
  seedOldPeople,
  seedPerson,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createRequestRepository } from './index.js';
import { CONTRACT_PEOPLE, ann, storedOf } from './request-repository-contract.js';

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
/** What a later version of the app keeps of a request, each from its own migration on. */
const ADDED: readonly (readonly [string, string, Partial<KnownRequest>])[] = [
  [
    'a letter could be known as not sent',
    '_letters_not_sent',
    {
      notSent: {
        ...{ line: 1, at: new Date('2026-12-20T09:00:00.000Z') },
        letter: { to: 'new@alpha.example.org', subject: 'Größe 😀', text: 'Dear\nalpha' },
      },
    },
  ],
  [
    'it was noted with which details their texts were written',
    '_text_details',
    {
      details: {
        now: { name: 'a', addresses: 'b', where: 'c', place: 'd', law: 'g' },
        texts: [{ what: 'letter', text: 'e', with: { name: 'f' } }],
      },
    },
  ],
  [
    'it was noted that the removal tool writes nothing more',
    '_no_longer_handled',
    { noLongerHandled: 'left-out' },
  ],
];
const BOTH = [
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const;
/** Of this reference, time and history, as `stored-requests.test.ts` has it. */
const CHECKSUM = '4x6opBidQ_70U8hNa_oCelOQ1CdInMaiiBQNEmvKEXg';
const LOG = JSON.stringify(['Letter written.', 'Please delete my data.']);

describe.each(
  ADDED.flatMap(([what, tag, more]) =>
    BOTH.map((each) => [what, each[0], each[1], tag, more] as const),
  ),
)(
  '[migrations] [sent-log] [review-approve] requests from before %s, on %s',
  (_what, dialect, databaseIn, tag, more) => {
    it('are all there after an upgrade, say nothing of it, and keep it from then on', async () => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(
          older,
          entries.findIndex((entry) => entry.tag.endsWith(tag)),
        );
        const openIt = await databaseIn(folder);
        const first = await openIt(older);
        // With the columns that accounts and people had then.
        const owners = [...new Set(CONTRACT_PEOPLE.map(([, owner]) => owner))];
        await run(first, dialect, seedOldAccounts(owners, dialect));
        const people = CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner));
        await run(first, dialect, seedOldPeople(people));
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
        for (const name of Object.keys(more)) expect(request).not.toHaveProperty(name);
        const changes = {
          ...{ readAt: new Date(1_000), readFrom: undefined, removed: [], waiting: [], sent: [] },
          changed: [{ ...request, ...more }],
        };
        const repository = createRequestRepository(second);
        expect(await repository.save(ann, before.version, changes)).toBe(true);
        await second.close();

        const third = await openIt();
        try {
          const found = await createRequestRepository(third).find(ann, request.ref);
          expect(found?.request).toStrictEqual({ ...request, ...more });
        } finally {
          await third.close();
        }
      });
    });
  },
);
