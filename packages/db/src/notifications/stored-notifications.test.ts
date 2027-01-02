import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import type { ChannelRepository, EventRepository, MessagePage } from '@unlisted/core';
import Database from 'better-sqlite3';
import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { credentialRepositoryFor } from '../credentials/index.js';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import {
  CONTRACT_PEOPLE,
  START,
  alma,
  ann,
  at,
  event,
  id,
  minutesLater,
  ref,
} from './event-repository-contract.js';
import { createChannelRepository, createEventRepository } from './index.js';

/** What the shared contract suites cannot check, because it depends on how messages are stored. */

/** Stands for everything personal and secret. */
const MARKER = 'marker-of-something-personal';
const ALL = { onlyUnread: false, after: undefined, atMost: 50 } as const;
const databases = testDatabases();

const everythingIn = (value: unknown): string =>
  inspect(value, { depth: Infinity, showHidden: true });
const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

interface Stored {
  readonly events: EventRepository;
  readonly channels: ChannelRepository;
  readonly database: SqliteAppDatabase;
}

async function withPeople(
  open: () => Promise<SqliteAppDatabase>,
  use: (stored: Stored) => Promise<void>,
): Promise<void> {
  const database = await open();
  try {
    await seedPeople(database, CONTRACT_PEOPLE);
    const [events, channels] = [createEventRepository(database), createChannelRepository(database)];
    await use({ events, channels, database });
  } finally {
    await database.close();
  }
}

/** Runs a statement that Drizzle's own types would not allow. */
async function run(database: SqliteAppDatabase, statement: SQL): Promise<void> {
  const { db } = database;
  if ((database.dialect as string) === 'sqlite') db.run(statement);
  else await (db as unknown as PostgresDatabase).execute(statement);
}

/** Calls this with each query just before it runs. */
function beforeEachQuery({ db }: SqliteAppDatabase, call: () => void): void {
  const { $client } = db as typeof db & { readonly $client: Database.Database };
  const prepare = $client.prepare.bind($client);
  vi.spyOn($client, 'prepare').mockImplementation((query) => {
    call();
    return prepare(query);
  });
}

const channel = (name: string) =>
  ({
    id: name,
    accountId: alma,
    kind: 'ntfy',
    settings: { server: 'https://ntfy.example.org' },
    isEnabled: true,
    kinds: ['action_needed'],
  }) as const;

const bytes = sql.raw(`x'${Buffer.from(MARKER).toString('hex')}'`);
const words = sql.raw(`'${MARKER}'`);
const json = (value: unknown): SQL => sql.raw(`'${JSON.stringify(value)}'`);
type Damage = Readonly<Record<string, readonly (readonly [column: string, value: SQL])[]>>;

const EVENT_DAMAGE: Damage = {
  SQLite: [
    ['kind', words],
    ['kind', bytes],
    ['payload', words],
    ['payload', bytes],
    ['payload', json([MARKER])],
    ['payload', json({ requests: [MARKER] })],
    ['occurred_at', words],
    ['occurred_at', bytes],
    ['occurred_at', sql.raw('9e15')],
  ],
  Postgres: [
    ['kind', words],
    ['payload', json(MARKER)],
    ['payload', json({ requests: MARKER })],
    ['payload', json({ requests: [MARKER] })],
    ['occurred_at', sql.raw(`'infinity'`)],
    ['occurred_at', sql.raw(`'-infinity'`)],
  ],
};

describe.each(databases)('[data-model] a damaged event in %s', (name, open) => {
  it.each(EVENT_DAMAGE[name] ?? [])(
    'is named by its place alone when %s is wrong (%#), and hides no other',
    async (column, value) => {
      await withPeople(open, async ({ events, database }) => {
        for (const [index, each] of ['e1', 'e2', 'e3'].entries()) {
          await events.add(event(each, index), [alma]);
        }
        await run(database, sql`update event set ${sql.raw(column)} = ${value} where id = 'e2'`);
        const place = `event.${column}`;
        const page = await events.list(alma, [ann], ALL);
        expect(page?.messages.map((message) => message.id)).toEqual(['e3', 'e1']);
        expect(page).toMatchObject({ damaged: [{ id: 'e2', place }], unread: 3 });
        const error = await failureOf(events.find(alma, id('e2')));
        expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', place });
        expect(everythingIn([page, error])).not.toContain(MARKER);

        // Page by page, wherever the damaged one stands.
        const seen: unknown[] = [];
        let after = undefined as MessagePage['after'];
        do {
          const one = await events.list(alma, [ann], { ...ALL, after, atMost: 1 });
          seen.push(one?.messages[0]?.id ?? one?.damaged[0]?.id);
          after = one?.after;
        } while (after !== undefined && seen.length < 9);
        expect([...seen].sort()).toEqual(['e1', 'e2', 'e3']);
        // It goes with all others, also when nobody can tell how old it is.
        const newest = page?.newest;
        expect(newest).toEqual(at('e3', 2));
        expect(await events.markAll(alma, [ann], at('e3', 2), START)).toBe(true);
        expect((await events.list(alma, [ann], ALL))?.unread).toBe(0);
      });
    },
  );

  it('takes what comes from the same job, and can be read again', async () => {
    await withPeople(open, async ({ events, database }) => {
      const first = event('e1', 0, { job: 'job-1' });
      await events.add(first, [alma]);
      await run(database, sql`update event set payload = ${json([MARKER])}`);
      const again = { ...first, id: id('e2'), payload: { requests: [ref(2)] } };
      expect(await events.add(again, [alma])).toEqual({ id: 'e1', isNew: false });
      expect((await events.find(alma, id('e1')))?.payload).toEqual({ requests: [ref(2)] });
    });
  });

  it('is not made of a message of a newer version of the app that says more', async () => {
    await withPeople(open, async ({ events, database }) => {
      await events.add(event('e1'), [alma]);
      const more = { requests: ['req-00000001'], somethingNew: 5 };
      await run(database, sql`update event set payload = ${json(more)}`);
      expect((await events.find(alma, id('e1')))?.payload).toEqual({ requests: [ref(1)] });
    });
  });
});

const CHANNEL_DAMAGE: Damage = {
  SQLite: [
    ['kind', bytes],
    ['settings', words],
    ['settings', json([MARKER])],
    ['enabled', words],
    ['enabled', sql.raw('2')],
    ['event_filters', words],
    ['event_filters', json({ kind: MARKER })],
  ],
  Postgres: [
    ['settings', json([MARKER])],
    ['settings', json(null)],
    ['event_filters', json({ kind: MARKER })],
  ],
};

describe.each(databases)('[data-model] a damaged channel in %s', (name, open) => {
  it.each(CHANNEL_DAMAGE[name] ?? [])(
    'is named by its place alone when %s is wrong (%#), and hides no other',
    async (column, value) => {
      await withPeople(open, async ({ channels, database }) => {
        await channels.add(channel('one'));
        await channels.add(channel('two'));
        const its = sql`where id = 'one'`;
        await run(
          database,
          sql`update notification_channel set ${sql.raw(column)} = ${value} ${its}`,
        );
        const list = await channels.list(alma);
        expect(list).toEqual({
          channels: [{ ...channel('two'), failure: undefined }],
          damaged: [`notification_channel.${column}`],
        });
        await channels.remove(alma, 'one');
        expect((await channels.list(alma)).damaged).toEqual([]);
      });
    },
  );

  it('works on when only the note about its last message is wrong', async () => {
    await withPeople(open, async ({ channels, database }) => {
      await channels.add(channel('one'));
      await channels.saveOutcome(alma, 'one', { at: START, problem: 'refused' });
      await run(database, sql`update notification_channel set failure = ${words}`);
      const [its] = (await channels.list(alma)).channels;
      expect(its?.failure).toEqual({ at: START, problem: 'other' });
      const never = name === 'SQLite' ? words : sql.raw(`'infinity'`);
      await run(database, sql`update notification_channel set failed_at = ${never}`);
      expect((await channels.list(alma)).channels).toEqual([
        { ...channel('one'), failure: undefined },
      ]);
    });
  });

  it('does not come from a kind of event that this version does not know', async () => {
    await withPeople(open, async ({ channels, database }) => {
      await channels.add(channel('one'));
      const kinds = json(['something_new', 'reply_received']);
      await run(database, sql`update notification_channel set event_filters = ${kinds}`);
      expect((await channels.list(alma)).channels).toMatchObject([{ kinds: ['reply_received'] }]);
    });
  });
});

describe.each(databases)('[secret-storage] the secret of a channel in %s', (_name, open) => {
  it('stays when the channel changes, and is in no list and no error', async () => {
    await withPeople(open, async ({ channels, database }) => {
      const secrets = credentialRepositoryFor(database);
      await channels.add(channel('one'));
      await secrets.saveChannelSecret(alma, 'one', MARKER);
      await channels.choose(alma, 'one', { isEnabled: false, kinds: [] });
      await channels.saveOutcome(alma, 'one', { at: START, problem: 'secret' });
      expect(await secrets.findChannelSecret(alma, 'one')).toEqual({ sealedSecret: MARKER });
      const settings = { address: MARKER };
      const error = await failureOf(channels.add({ ...channel('one'), settings }));
      expect(error).toBeInstanceOf(Error);
      expect(everythingIn([error, await channels.list(alma)])).not.toContain(MARKER);
    });
  });

  it('changes together with the address, and the choice of the person stays', async () => {
    await withPeople(open, async ({ channels, database }) => {
      const secrets = credentialRepositoryFor(database);
      await channels.add({ ...channel('one'), isEnabled: false });
      await channels.add(channel('two'));
      await secrets.saveChannelSecret(alma, 'one', MARKER);
      await channels.saveOutcome(alma, 'one', { at: START, problem: 'refused' });
      const settings = { server: 'https://two.example.org' };
      const changed = { settings, sealedSecret: 'sealed-2' };
      expect(await secrets.replaceChannel(alma, 'one', changed)).toBe(true);
      expect((await channels.list(alma)).channels).toEqual([
        { ...channel('one'), isEnabled: false, settings, failure: undefined },
        { ...channel('two'), failure: undefined },
      ]);
      expect(await secrets.findChannelSecret(alma, 'one')).toEqual({ sealedSecret: 'sealed-2' });
    });
  });
});

describe.each(databases)('[notify-inbox] events in %s', (_name, open) => {
  it('stay when the job that they come from is gone', async () => {
    await withPeople(open, async ({ events, database }) => {
      const { db, schema } = database;
      await db.insert(schema.job).values({
        id: 'job-1',
        personId: ann,
        kind: 'prepare',
        state: 'done',
        requestedBy: alma,
        createdAt: START,
      });
      await events.add(event('e1', 0, { job: 'job-1' }), [alma]);
      const [its] = await db.select({ jobId: schema.event.jobId }).from(schema.event);
      expect(its?.jobId).toBe('job-1');
      await db.delete(schema.job).where(eq(schema.job.id, 'job-1'));
      expect(await events.find(alma, id('e1'))).toBeDefined();
    });
  });
});

describe('[notify-dedup] two processes of the app on one SQLite file', () => {
  it('do not write between what a change reads and what it writes', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      await withPeople(
        () => openSqlite({ path, ...APP }),
        async ({ events, database }) => {
          // It never waits for the file, because both are in this process.
          const two = new Database(path, { timeout: 0 });
          const others: string[] = [];
          beforeEachQuery(database, () => {
            try {
              two.exec('BEGIN IMMEDIATE; ROLLBACK');
              others.push('wrote');
            } catch (error) {
              others.push(String((error as { code?: unknown }).code));
            }
          });
          try {
            await events.add(event('e1', 0, { job: 'job-1' }), [alma]);
            const payload = { requests: [ref(2)] };
            await events.add(event('e2', 1, { job: 'job-1', payload }), [alma]);
            expect(await events.markAll(alma, [ann], at('e1', 1), START)).toBe(true);
          } finally {
            two.close();
          }
          expect(others.length).toBeGreaterThan(8);
          expect(new Set(others)).toEqual(new Set(['SQLITE_BUSY']));
        },
      );
    });
  });

  it('do not take a disk that fails for damage', async () => {
    await withPeople(openTestSqlite, async ({ events, channels, database }) => {
      await events.add(event('e1'), [alma]);
      beforeEachQuery(database, () => {
        throw new Database.SqliteError('disk I/O error', 'SQLITE_IOERR');
      });
      for (const work of [
        () => events.add(event('e2'), [alma]),
        () => events.list(alma, [ann], ALL),
        () => events.find(alma, id('e1')),
        () => channels.list(alma),
      ]) {
        await expect(work()).rejects.toMatchObject({ code: 'SQLITE_IOERR' });
      }
    });
  });
});

describe('[notify-dedup] a Postgres connection with a stricter isolation level', () => {
  // As for replies: a save that waited for another one would not see what that one saved.
  it('does not change how events are saved', async () => {
    const postgres = databases.find(([name]) => name === 'Postgres');
    if (postgres === undefined) throw new Error('Expected a test database');
    await withPeople(postgres[1], async ({ events, database }) => {
      await run(database, sql`set default_transaction_isolation = 'serializable'`);
      await run(database, sql`create table level (name text primary key)`);
      await run(
        database,
        sql`create function note_level() returns trigger language plpgsql as $$ begin
          insert into level values (current_setting('transaction_isolation')) on conflict do nothing;
          return new; end $$`,
      );
      await run(
        database,
        sql`create trigger note_level before insert or update on event
          for each row execute function note_level()`,
      );
      await events.add(event('e1', 0, { job: 'job-1' }), [alma]);
      await events.add(event('e2', 0, { job: 'job-1' }), [alma]);
      const { db } = database as unknown as { readonly db: PostgresDatabase };
      const levels = await db.execute(sql`select name from level`);
      expect(levels).toMatchObject({ rows: [{ name: 'read committed' }] });
    });
  });
});

/** What the tables of version 1 can hold: one read and one unread message, and a channel. */
async function seedOld(database: SqliteAppDatabase, dialect: Dialect): Promise<void> {
  const time = dialect === 'sqlite' ? String(START.getTime()) : `'${START.toISOString()}'`;
  for (const statement of [
    `insert into account (id, display_name, email, role, status, created_at, updated_at)
      values ('${alma}', 'Synthetic', 'owner@example.org', 'user', 'active', ${time}, ${time})`,
    `insert into person (id, owner_account_id, display_name, review_mode, autopilot, status)
      values ('${ann}', '${alma}', 'Synthetic', 'every_batch', false, 'active')`,
    `insert into event (id, person_id, kind, severity, payload, occurred_at) values
      ('old-1', '${ann}', 'action_needed', 'warning', '{}', ${time}),
      ('old-2', '${ann}', 'action_needed', 'warning', '{}', ${time})`,
    `insert into notification (account_id, event_id, read_at) values
      ('${alma}', 'old-1', ${time}), ('${alma}', 'old-2', null)`,
    `insert into notification_channel
      (id, account_id, kind, settings, encrypted_secret, enabled, event_filters) values
      ('old', '${alma}', 'ntfy', '{"server":"https://ntfy.example.org"}', 'sealed', true,
        '["action_needed"]')`,
  ]) {
    await run(database, sql.raw(statement));
  }
}
const upgradedPostgres = sharedPostgres();

/** Opens the same database each time, with the migrations of this version of the app or an older one. */
type Open = (migrationsFolder?: string) => Promise<SqliteAppDatabase>;
const sqliteIn = (folder: string): Promise<Open> =>
  Promise.resolve((migrationsFolder = migrationsFolderFor('sqlite')) =>
    openSqlite({ path: join(folder, 'unlisted.db'), ...APP, migrationsFolder }),
  );
async function postgresIn(): Promise<Open> {
  const client = await upgradedPostgres();
  return async (migrationsFolder = migrationsFolderFor('postgres')) => {
    const options = { ...APP, migrationsFolder, backup: () => Promise.resolve() };
    return (await preparePostgres(connectPglite(client), options)) as unknown as SqliteAppDatabase;
  };
}

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)('[migrations] messages from before this version, on %s', (dialect, databaseIn) => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    'are kept after an upgrade from version %d',
    async (version) => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, version);
        const open = await databaseIn(folder);
        const first = await open(older);
        await seedOld(first, dialect);
        await first.close();

        const database = await open();
        try {
          const events = createEventRepository(database);
          const page = await events.list(alma, [ann], ALL);
          const old = { personId: ann, kind: 'action_needed', payload: {}, occurredAt: START };
          expect(page).toEqual({
            messages: [
              { id: 'old-2', ...old, isRead: false },
              { id: 'old-1', ...old, isRead: true },
            ],
            damaged: [],
            unread: 1,
            newest: { id: 'old-2', occurredAt: START },
            after: undefined,
          });
          const added = { kind: 'action_needed', payload: { forms: [ref(1)] } } as const;
          for (const isNew of [true, false]) {
            const its = event(isNew ? 'e1' : 'e2', 1, { job: 'job-1', ...added });
            expect(await events.add(its, [alma])).toEqual({ id: 'e1', isNew });
          }
          expect((await events.find(alma, id('e1')))?.occurredAt).toEqual(minutesLater(1));

          const channels = createChannelRepository(database);
          expect((await channels.list(alma)).channels).toEqual([
            { ...channel('old'), failure: undefined },
          ]);
          const secrets = credentialRepositoryFor(database);
          expect(await secrets.findChannelSecret(alma, 'old')).toEqual({ sealedSecret: 'sealed' });
        } finally {
          await database.close();
        }
      });
    },
  );
});
