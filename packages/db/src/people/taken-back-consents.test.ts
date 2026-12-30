import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { UnreadablePersonError, asAccountId, type Person } from '@unlisted/core';
import { FakePersonFolders, RecordingLogger } from '@unlisted/testing';
import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  START,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  readJournal,
  seedAccounts,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';
import { ann, ben, consentBy, newPerson } from './person-repository-contract.js';
import { peopleWith } from './test-support.js';

/** What the shared contract suite cannot check, because it depends on how it is stored. */

type TestDatabase = Awaited<ReturnType<typeof openTestSqlite>>;

const owner = asAccountId('account-owner');
const helper = asAccountId('account-helper');
const takenBack = { by: owner, at: START };
const emptyPostgres = sharedPostgres();
/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

/** The work as a promise: one database answers at once, and the other later. */
const attempt = async (work: () => PromiseLike<unknown>): Promise<unknown> => work();

/** Ann, whose consent was taken back, and Ben, whose consent counts. */
async function withAnn(
  open: () => Promise<TestDatabase>,
  run: (database: TestDatabase) => Promise<void>,
): Promise<void> {
  const database = await open();
  try {
    await database.db.insert(database.schema.account).values(seedAccounts([owner, helper]));
    const repository = createPersonRepository(database);
    await repository.add(newPerson(ann, { consent: consentBy(owner) }));
    await repository.add(newPerson(ben, { consent: consentBy(owner) }));
    expect(await repository.takeBackConsent(ann, takenBack)).toBe(true);
    await run(database);
  } finally {
    await database.close();
  }
}

describe.each([
  ['SQLite', openTestSqlite],
  ['Postgres', openTestPostgres],
])('[consent] the record that a consent was taken back, on %s', (_name, open) => {
  it('cannot be changed or replaced, whatever writes to the database', async () => {
    await withAnn(open, async (database) => {
      const { db, schema } = database;
      const { consentTakenBack } = schema;
      const before = await createPersonRepository(database).listConsents(ann);
      const changed = { takenBackBy: 'account-other' };
      await expect(attempt(() => db.update(consentTakenBack).set(changed))).rejects.toThrow();
      const [row] = await db.select().from(consentTakenBack);
      if (row === undefined) throw new Error('The record is gone');
      const again = { ...row, ...changed };
      await expect(attempt(() => db.insert(consentTakenBack).values(again))).rejects.toThrow();
      const target = [consentTakenBack.personId, consentTakenBack.number];
      await expect(
        attempt(() =>
          db.insert(consentTakenBack).values(again).onConflictDoUpdate({ target, set: changed }),
        ),
      ).rejects.toThrow();
      if ((database.dialect as string) === 'sqlite') {
        const replace = sql`insert or replace into consent_taken_back select person_id, number, 'x', 1 from consent_taken_back`;
        await expect(attempt(() => Promise.resolve(db.run(replace)))).rejects.toThrow();
      }
      expect(await createPersonRepository(database).listConsents(ann)).toEqual(before);
    });
  });

  it('goes only together with the person, whatever writes to the database', async () => {
    await withAnn(open, async ({ db, schema }) => {
      const { consent, consentTakenBack, person } = schema;
      await expect(attempt(() => db.delete(consentTakenBack))).rejects.toThrow();
      await expect(attempt(() => db.delete(consent))).rejects.toThrow();
      expect(await db.select().from(consentTakenBack)).toHaveLength(1);
      await db.delete(person).where(eq(person.id, ann));
      expect(await db.select().from(consentTakenBack)).toEqual([]);
      expect(await db.select({ personId: consent.personId }).from(consent)).toEqual([
        { personId: ben },
      ]);
    });
  });

  it('can only be about a consent that there is', async () => {
    await withAnn(open, async ({ db, schema }) => {
      const row = { personId: ben, number: 2, takenBackBy: owner, takenBackAt: START };
      await expect(attempt(() => db.insert(schema.consentTakenBack).values(row))).rejects.toThrow();
    });
  });

  it('is saved together with the new version of the details, or not at all', async () => {
    await withAnn(open, async (database) => {
      const repository = createPersonRepository(database);
      const before = await repository.find(ben);
      const { db } = database;
      const isSqlite = (database.dialect as string) === 'sqlite';
      const run = (statement: string): Promise<unknown> =>
        attempt(() =>
          isSqlite
            ? Promise.resolve(db.run(sql.raw(statement)))
            : (db as unknown as PostgresDatabase).execute(sql.raw(statement)),
        );
      if (isSqlite) {
        await run(
          `create trigger stop before update on person begin select raise(abort, 'marker'); end`,
        );
      } else {
        await run(
          `create function stop() returns trigger language plpgsql as $$ begin raise 'marker'; end $$`,
        );
        await run(
          `create trigger stop before update on person for each row execute function stop()`,
        );
      }
      const error: unknown = await repository
        .takeBackConsent(ben, takenBack)
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(await repository.find(ben)).toEqual(before);
      expect(await repository.listConsents(ben)).toMatchObject([{ takenBack: undefined }]);
    });
  });

  it('[isolation-rule-2] is in no error', async () => {
    await withAnn(open, async (database) => {
      const { db, schema } = database;
      const repository = createPersonRepository(database);
      const row = { personId: ann, number: 1, takenBackBy: 'account-marker', takenBackAt: START };
      const failures = [
        () => attempt(() => db.insert(schema.consentTakenBack).values(row)),
        () => attempt(() => db.insert(schema.consentTakenBack).values({ ...row, number: 7 })),
        () => repository.takeBackConsent(ben, { by: 'account-marker' as never, at: null as never }),
      ];
      for (const failure of failures) {
        const error: unknown = await failure().catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(Error);
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toMatch(/marker/i);
      }
    });
  });
});

describe('[consent] one damaged value after a consent was taken back, in SQLite', () => {
  /** Each value alone. The database refuses this, so its checks and triggers are off. */
  async function withDamaged(
    damage: SQL,
    run: (database: TestDatabase) => Promise<void>,
    before: (database: TestDatabase) => Promise<unknown> = () => Promise.resolve(),
  ): Promise<void> {
    await withAnn(openTestSqlite, async (database) => {
      await before(database);
      const { db } = database;
      const triggers = db.all<{ name: string }>(
        sql`select name from sqlite_master where type = 'trigger'`,
      );
      for (const { name } of triggers) db.run(sql`drop trigger ${sql.identifier(name)}`);
      db.run(sql`pragma foreign_keys = off`);
      db.run(damage);
      await run(database);
    });
  }

  const set = (table: string, column: string, value: SQL, where = sql`1 = 1`): SQL =>
    sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${value} where person_id = ${ann} and ${where}`;
  const version = (value: SQL): SQL =>
    sql`update person set profile_version = ${value} where id = ${ann}`;
  /** What a number can become: another one that is likely or far away, and what is no number. */
  const VALUES: readonly SQL[] = [
    ...[-2_147_483_648, -1, 0, 1, 2, 3, 4, 1_999_999_998, 1_999_999_999, 2_000_000_000].map(
      (value) => sql`${value}`,
    ),
    sql`9007199254740991`,
    sql`9223372036854775807`,
    sql`1.5`,
    sql`9e999`,
    sql`-9e999`,
    sql`'marker'`,
    sql`x'31'`,
  ];
  const named = (what: string, damage: (value: SQL) => SQL): [string, SQL][] =>
    VALUES.map((value, index) => [`${what}, value ${String(index)}`, damage(value)]);
  const NUMBERS: readonly [string, SQL][] = [
    ...named('the version of the details', version),
    ...named('the version in the consent', (value) => set('consent', 'profile_version', value)),
    ...named('the number of the consent', (value) => set('consent', 'number', value)),
    ...named('the number that was taken back', (value) =>
      set('consent_taken_back', 'number', value),
    ),
  ];
  const DAMAGE: readonly [string, SQL][] = [
    ...NUMBERS,
    ['whose it is, in bytes', set('consent_taken_back', 'person_id', sql`cast(person_id as blob)`)],
    ['whose it is, somebody else', set('consent_taken_back', 'person_id', sql`${ben}`)],
    ['when it was', set('consent_taken_back', 'taken_back_at', sql`'marker'`)],
    ['who did it', set('consent_taken_back', 'taken_back_by', sql`x'6d61726b6572'`)],
    ['the whole record is gone', sql`delete from consent_taken_back`],
    ['the consent is gone', sql`delete from consent where person_id = ${ann}`],
  ];

  /** What `People` would get, or that nobody can read it. Nothing is sent in either case. */
  const read = async (database: TestDatabase): Promise<Person | 'unreadable'> => {
    const answer = await createPersonRepository(database)
      .find(ann)
      .catch((error: unknown) => {
        if (error instanceof UnreadablePersonError) return 'unreadable' as const;
        throw error;
      });
    if (answer === undefined) throw new Error('The person is gone');
    return answer;
  };

  /** Agrees the way the owner would: after entering the details again, if they have to. */
  async function agreeAgain(database: TestDatabase): Promise<Person | 'unreadable'> {
    const repository = createPersonRepository(database);
    const { profile } = newPerson(ann);
    if ((await read(database)) === 'unreadable') {
      expect(await repository.replaceUnreadable(ann, { profile })).toBe('saved');
    }
    const now = await read(database);
    if (now === 'unreadable') throw new Error('Entering the details again did not help');
    expect(now.consent).toBeUndefined();
    const again = consentBy(owner, { wording: 'Agreed again' });
    expect(await repository.addConsent(ann, now.profileVersion, again)).toBe(true);
    return read(database);
  }

  it.each(DAMAGE)('never makes it count, and a new one counts: %s', async (_what, damage) => {
    await withDamaged(damage, async (database) => {
      const now = await read(database);
      if (now !== 'unreadable') expect(now.consent).toBeUndefined();
      expect(await agreeAgain(database)).toMatchObject({ consent: { wording: 'Agreed again' } });
      // And that one can be taken back as well.
      const repository = createPersonRepository(database);
      expect(await repository.takeBackConsent(ann, takenBack)).toBe(true);
      expect((await repository.find(ann))?.consent).toBeUndefined();
    });
  });

  it.each(DAMAGE)('does not let an old screen bring it back: %s', async (_what, damage) => {
    await withDamaged(damage, async (database) => {
      const repository = createPersonRepository(database);
      const known = createKnownPeople(database, APP.clock);
      const people = peopleWith({
        database,
        repository,
        folders: new FakePersonFolders(known),
        logger: new RecordingLogger(),
      });
      const actor = { accountId: owner, role: 'user' } as const;
      const consent = { givenFor: 'self', wording: 'Late' } as const;
      const profile = {
        name: 'Ann Example',
        email: 'requests@example.org',
        country: 'United Kingdom',
        place: 'uk',
      };
      await people.giveConsent(actor, ann, { basedOn: 1, ...consent });
      await people.changeProfile(actor, ann, { basedOn: 1, profile, consent });
      const now = await read(database);
      if (now !== 'unreadable') expect(now.consent).toBeUndefined();
    });
  });

  /** With a new consent, so that there is one that counts, and one that never may again. */
  const agreed = async (database: TestDatabase): Promise<void> => {
    const again = consentBy(owner, { wording: 'New' });
    expect(await createPersonRepository(database).addConsent(ann, 2, again)).toBe(true);
  };

  it.each([
    ...named('the version of the details', version),
    ...['first', 'new'].flatMap((which, index) => {
      const own = sql`number = ${index + 1}`;
      return [
        ...named(`the version in the ${which} consent`, (value) =>
          set('consent', 'profile_version', value, own),
        ),
        ...named(`the number of the ${which} consent`, (value) =>
          // Two of one number are refused, whatever writes them.
          set('consent', 'number', value, sql`${own} and ${value} not in (1, 2)`),
        ),
      ];
    }),
    ...named('the number that was taken back', (value) =>
      set('consent_taken_back', 'number', value),
    ),
  ])('counts only the new consent that came after it, if any: %s', async (_what, damage) => {
    await withDamaged(
      damage,
      async (database) => {
        const now = await read(database);
        if (now !== 'unreadable' && now.consent !== undefined) {
          expect(now.consent.wording).toBe('New');
        } else {
          const again = await agreeAgain(database);
          expect(again).toMatchObject({ consent: { wording: 'Agreed again' } });
        }
      },
      agreed,
    );
  });

  it.each([
    ['consent_taken_back.taken_back_at', set('consent_taken_back', 'taken_back_at', sql`'marker'`)],
    ['consent_taken_back.number', set('consent_taken_back', 'number', sql`'marker'`)],
    ['consent_taken_back.number', set('consent_taken_back', 'number', sql`7`)],
  ])(
    'is named without the value when the history is read, because it would be wrong: %s',
    async (column, damage) => {
      await withDamaged(damage, async (database) => {
        const repository = createPersonRepository(database);
        const error: unknown = await repository
          .listConsents(ann)
          .catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(UnreadablePersonError);
        expect(error).toMatchObject({ personId: ann, column });
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain('marker');
        expect(await repository.listConsents(ben)).toHaveLength(1);
      });
    },
  );

  it('in the version of the details is named, when it is one whose consent was taken back', async () => {
    await withDamaged(version(sql`1`), async (database) => {
      const error: unknown = await createPersonRepository(database)
        .find(ann)
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(UnreadablePersonError);
      expect(error).toMatchObject({ personId: ann, column: 'person.profile_version' });
    });
  });
});

/** Every version that an app of before may have left behind: how many migrations it had. */
const { entries } = await readJournal(migrationsFolderFor('sqlite'));
const OLDER = entries.map((_entry, index) => index).slice(1);
/** The first version that stores the details and consents. */
const WITH_CONSENTS = 4;

/** Names only the columns that there were in the version. */
const oldRows = (migrations: number): readonly SQL[] => [
  sql`insert into person (id, owner_account_id, display_name, jurisdiction, review_mode, autopilot, status)
    values (${ann}, ${owner}, 'Old Example', 'australia', 'every_batch', false, 'active')`,
  sql`insert into person_access (person_id, account_id, rights) values (${ann}, ${helper}, 'manage')`,
  ...(migrations < WITH_CONSENTS
    ? []
    : [
        sql`update person set full_name = 'Ann Example', email = 'requests@example.org', profile_version = 1`,
        sql`insert into consent (person_id, number, profile_version, given_by, given_at, given_for, wording)
          select ${ann}, 1, 1, ${owner}, created_at, 'self', 'I agreed before' from account where id = ${owner}`,
      ]),
];

interface UpgradedDatabase {
  /** Opens the same database again, with the migrations of this version of the app or an older one. */
  readonly open: (migrationsFolder?: string) => Promise<TestDatabase>;
  readonly run: (database: TestDatabase, statement: SQL) => Promise<unknown>;
  /** Everything that the migrations have made. */
  readonly structure: (database: TestDatabase) => Promise<unknown>;
}

const sqliteIn = (folder: string): Promise<UpgradedDatabase> =>
  Promise.resolve({
    open: (migrationsFolder = migrationsFolderFor('sqlite')) =>
      openSqlite({ path: join(folder, 'unlisted.db'), ...APP, migrationsFolder }),
    run: ({ db }, statement) => attempt(() => Promise.resolve(db.run(statement))),
    structure: ({ db }) =>
      Promise.resolve(db.all(sql`select type, name, sql from sqlite_master order by type, name`)),
  });

async function postgresIn(): Promise<UpgradedDatabase> {
  const client = await emptyPostgres();
  const catalog = `
    select table_name || '.' || column_name as name,
      concat_ws(' ', data_type, is_nullable, column_default) as definition
      from information_schema.columns where table_schema = 'public'
    union all select conname, pg_get_constraintdef(oid) from pg_constraint
      where connamespace = 'public'::regnamespace
    union all select tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select indexname, indexdef from pg_indexes where schemaname = 'public'
    order by 1, 2`;
  return {
    open: async (migrationsFolder = migrationsFolderFor('postgres')) => {
      const backup = (): Promise<void> => Promise.resolve();
      const options = { ...APP, migrationsFolder, backup };
      return (await preparePostgres(connectPglite(client), options)) as unknown as TestDatabase;
    },
    run: ({ db }, statement) =>
      attempt(() => (db as unknown as PostgresDatabase).execute(statement)),
    structure: async () => (await client.query(catalog)).rows,
  };
}

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)('[migrations] an upgrade of %s', (dialect, databaseIn) => {
  it.each(OLDER)(
    'from version %i keeps a consent and a share, and gives nobody more than before',
    async (migrations) => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, migrations);
        const { open, run, structure } = await databaseIn(folder);
        const first = await open(older);
        await first.db.insert(first.schema.account).values(seedAccounts([owner, helper]));
        for (const statement of oldRows(migrations)) await run(first, statement);
        if (dialect === 'sqlite') await first.close();

        const database = await open();
        const repository = createPersonRepository(database);
        const hadConsent = migrations >= WITH_CONSENTS;
        const before = await repository.find(ann);
        expect(before?.consent?.wording).toBe(hadConsent ? 'I agreed before' : undefined);
        expect(await database.accessRepository.findGrant(ann, helper)).toEqual({
          right: 'manage',
          permissions: [],
        });
        expect(await repository.takeBackConsent(ann, takenBack)).toBe(hadConsent);
        expect((await repository.find(ann))?.consent).toBeUndefined();
        const history = await repository.listConsents(ann);
        expect(history).toMatchObject(hadConsent ? [{ takenBack }] : []);

        const upgraded = await structure(database);
        await database.close();
        await withTempFolder(async (another) => {
          const fresh = await databaseIn(another);
          const empty = await fresh.open();
          expect(await fresh.structure(empty)).toEqual(upgraded);
          const triggers = ['consent_taken_back_not_changed', 'consent_taken_back_not_deleted'];
          for (const trigger of triggers) expect(JSON.stringify(upgraded)).toContain(trigger);
          await empty.close();
        });
      });
    },
  );
});
