import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { asAccountId, asPersonId } from '@unlisted/core';
import type { MailServerInUse, MailServerListRepository } from '@unlisted/core';
import { FakeAllowedMailServers } from '@unlisted/testing';
import { sql, type SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  connectPglite,
  keepFirstMigrations,
  readJournal,
  seedAccounts,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createAllowedMailServers } from './index.js';

/** All data is synthetic, and nothing here connects to anything. */

const owner = asAccountId('account-owner');
const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const SEND = { host: 'mail.example.org', port: 587, use: 'sending' } as const;
const READ = { host: 'mail.example.org', port: 993, use: 'reading' } as const;

const settings = (sending: string, port = 587) => ({
  username: 'somebody',
  sending: { host: sending, port, security: 'starttls' },
  reading: { host: 'mail.example.org', port: 993, security: 'ssl' },
});

interface Harness {
  readonly repository: MailServerListRepository;
  /** Saves one more mailbox with these settings. */
  readonly addMailbox: (settings: object) => Promise<void>;
  readonly close: () => Promise<void>;
}
const databases = testDatabases();
const harnesses: readonly (readonly [string, () => Promise<Harness>])[] = [
  [
    'FakeAllowedMailServers',
    () => {
      const repository = new FakeAllowedMailServers();
      const addMailbox = (its: object): Promise<void> => {
        repository.mailboxes.push(its);
        return Promise.resolve();
      };
      return Promise.resolve({ repository, addMailbox, close: () => Promise.resolve() });
    },
  ],
  ...databases.map(
    ([name, open]) =>
      [
        name,
        async () => {
          const database = await open();
          await seedPeople(database, [[ann, owner]]);
          return {
            repository: createAllowedMailServers(database),
            addMailbox: (its: object) => addMailbox(database, its),
            close: database.close,
          };
        },
      ] as const,
  ),
];

let mailboxes = 0;
async function addMailbox({ db, schema }: SqliteAppDatabase, its: object, personId = ann) {
  mailboxes += 1;
  const id = `mailbox-${String(mailboxes)}`;
  await db
    .insert(schema.mailConnection)
    .values({ id, personId, kind: 'smtp-imap', settings: { ...its } });
}

describe.each(harnesses)('[contract-tests] MailServerListRepository: %s', (_name, create) => {
  let harness: Harness;
  let repository: MailServerListRepository;
  const add = async (server: MailServerInUse): Promise<number> => {
    const number = await repository.add(server);
    if (number === undefined) throw new Error('It was there already');
    return number;
  };
  beforeEach(async () => {
    harness = await create();
    ({ repository } = harness);
  });
  afterEach(() => harness.close());

  it('[outbound-urls] allows nothing at first', async () => {
    expect(await repository.isAllowed(SEND)).toBe(false);
    expect(await repository.list()).toEqual({ servers: [], unreadable: [] });
  });

  it('[outbound-urls] allows exactly this name, port and use, from that moment on', async () => {
    const number = await add(SEND);
    expect(await repository.isAllowed(SEND)).toBe(true);
    const others: readonly MailServerInUse[] = [
      { ...SEND, port: 465 },
      { ...SEND, use: 'reading' },
      { ...SEND, host: 'mail2.example.org' },
      { ...SEND, host: 'sub.mail.example.org' },
      { ...SEND, host: 'example.org' },
      { ...SEND, host: '%' },
      { ...SEND, host: 'MAIL.example.org' },
    ];
    for (const other of others) expect(await repository.isAllowed(other)).toBe(false);
    expect(await repository.list()).toEqual({
      servers: [{ number, ...SEND, mailboxes: 0 }],
      unreadable: [],
    });
  });

  it('[outbound-urls] has each server once, in the order in which they came', async () => {
    const first = await add(SEND);
    const second = await add(READ);
    expect(await repository.add({ ...SEND })).toBeUndefined();
    const third = await add({ ...SEND, port: 465 });
    const { servers } = await repository.list();
    expect(servers.map(({ number }) => number)).toEqual([first, second, third]);
  });

  it('[outbound-urls] counts the mailboxes that use exactly this server', async () => {
    await harness.addMailbox(settings(SEND.host));
    await harness.addMailbox(settings(SEND.host));
    await harness.addMailbox(settings('smtp.example.org'));
    await harness.addMailbox(settings(SEND.host, 465));
    await harness.addMailbox({ sending: { host: SEND.host, port: SEND.port } });
    await add(SEND);
    await add(READ);
    await add({ ...READ, use: 'sending' });
    const { servers } = await repository.list();
    expect(servers.map((server) => server.mailboxes)).toEqual([2, 4, 0]);
  });

  it('[outbound-urls] takes one back only with the right number of mailboxes', async () => {
    const number = await add(SEND);
    const other = await add(READ);
    await harness.addMailbox(settings(SEND.host));
    expect(await repository.takeBack(number, 0)).toEqual({ taken: false, mailboxes: 1 });
    expect(await repository.takeBack(number, 2)).toEqual({ taken: false, mailboxes: 1 });
    expect(await repository.isAllowed(SEND)).toBe(true);
    expect(await repository.takeBack(number, 1)).toEqual({ taken: true, mailboxes: 1 });
    expect(await repository.isAllowed(SEND)).toBe(false);
    expect(await repository.isAllowed(READ)).toBe(true);
    expect((await repository.list()).servers.map((its) => its.number)).toEqual([other]);
    expect(await repository.takeBack(number, 1)).toBeUndefined();
  });

  it('[audit-trail] never gives a number to another server, also not the newest one', async () => {
    const number = await add(SEND);
    await repository.takeBack(number, 0);
    expect(await add(SEND)).toBeGreaterThan(number);
  });
});

/** PGlite has no `run`, and SQLite no `execute`. */
async function run(database: SqliteAppDatabase, dialect: string, statement: SQL): Promise<void> {
  if (dialect.toLowerCase() === 'sqlite') database.db.run(statement);
  else await (database.db as unknown as PostgresDatabase).execute(statement);
}

const DAMAGE: readonly (readonly [string, string, MailServerInUse])[] = [
  ['a port for websites', 'port = 443', { ...SEND, port: 443 }],
  ['the old port for websites', 'port = 80', { ...SEND, port: 80 }],
  ['no port', 'port = 0', { ...SEND, port: 0 }],
  ['another use', `"use" = 'both'`, SEND],
  ['no name', `host = ''`, { ...SEND, host: '' }],
  ['a name for all', `host = '*'`, { ...SEND, host: '*' }],
  ['capital letters', `host = 'MAIL.example.org'`, { ...SEND, host: 'MAIL.example.org' }],
  ['a number for an address', `host = '127.1'`, { ...SEND, host: '127.1' }],
  ['a space', `host = 'mail.example.org '`, { ...SEND, host: 'mail.example.org ' }],
];
const ONLY_SQLITE: typeof DAMAGE = [
  ['text for a port', `port = '587x'`, SEND],
  ['a broken port', 'port = 587.5', { ...SEND, port: 587.5 }],
  ['bytes for a name', `host = x'6d61696c'`, { ...SEND, host: 'mail' }],
];

describe.each(databases)(
  '[outbound-urls] an allowed server that is damaged in %s',
  (name, open) => {
    it.each([...DAMAGE, ...(name === 'SQLite' ? ONLY_SQLITE : [])])(
      'allows nothing, and can be taken back: %s',
      async (_, damage, asked) => {
        const database = await open();
        try {
          await seedPeople(database, [[ann, owner]]);
          const repository = createAllowedMailServers(database);
          const number = (await repository.add(SEND)) ?? 0;
          const good = (await repository.add(READ)) ?? 0;
          await addMailbox(database, settings(SEND.host));
          const where = `where id = ${String(number)}`;
          await run(database, name, sql.raw(`update allowed_mail_server set ${damage} ${where}`));

          expect(await repository.isAllowed(asked)).toBe(false);
          expect(await repository.isAllowed(SEND)).toBe(false);
          expect(await repository.isAllowed(READ)).toBe(true);
          expect(await repository.list()).toEqual({
            servers: [{ number: good, ...READ, mailboxes: 1 }],
            unreadable: [number],
          });
          expect(await repository.takeBack(number, 0)).toEqual({ taken: true, mailboxes: 0 });
          expect((await repository.list()).unreadable).toEqual([]);
        } finally {
          await database.close();
        }
      },
    );

    it('can still be seen when a mailbox is damaged, which then counts for nobody', async () => {
      const database = await open();
      try {
        await seedPeople(database, [
          [ann, owner],
          [ben, owner],
        ]);
        const repository = createAllowedMailServers(database);
        const number = (await repository.add(SEND)) ?? 0;
        await addMailbox(database, settings(SEND.host));
        await addMailbox(database, settings(SEND.host), ben);
        const broken = name === 'SQLite' ? '{"sending":' : '"text"';
        await run(
          database,
          name,
          sql`update mail_connection set settings = ${broken} where person_id = ${ben}`,
        );
        expect((await repository.list()).servers).toEqual([{ number, ...SEND, mailboxes: 1 }]);
        expect(await repository.takeBack(number, 1)).toMatchObject({ taken: true });
      } finally {
        await database.close();
      }
    });
  },
);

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

/** How many migrations there were before the one that adds the list. */
const { entries } = await readJournal(migrationsFolderFor('sqlite'));
const ADDED = entries.findIndex(({ tag }) => tag.endsWith('_allowed_mail_servers'));

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const satisfies readonly (readonly [Dialect, unknown])[])(
  '[migrations] the list of allowed servers after an upgrade, on %s',
  (dialect, databaseIn) => {
    it.each(Array.from({ length: ADDED }, (_, index) => index + 1))(
      'from version %d: it is empty, and the mailboxes from before are counted',
      async (version) => {
        await withTempFolder(async (folder) => {
          const older = join(folder, 'older-migrations');
          await cp(migrationsFolderFor(dialect), older, { recursive: true });
          await keepFirstMigrations(older, version);
          const openIt = await databaseIn(folder);
          const first = await openIt(older);
          await first.db.insert(first.schema.account).values(seedAccounts([owner]));
          for (const statement of [
            sql`insert into person (id, owner_account_id, display_name, review_mode, status)
              values (${ann}, ${owner}, 'Synthetic', 'every_batch', 'active')`,
            sql`insert into mail_connection (id, person_id, kind, settings)
              values ('mailbox-old', ${ann}, 'smtp-imap', ${JSON.stringify(settings(SEND.host))})`,
          ]) {
            await run(first, dialect, statement);
          }
          await first.close();

          const database = await openIt();
          try {
            const repository = createAllowedMailServers(database);
            expect(await repository.list()).toEqual({ servers: [], unreadable: [] });
            expect(await repository.isAllowed(SEND)).toBe(false);
            const number = (await repository.add(SEND)) ?? 0;
            expect((await repository.list()).servers).toEqual([{ number, ...SEND, mailboxes: 1 }]);
          } finally {
            await database.close();
          }
        });
      },
    );
  },
);
