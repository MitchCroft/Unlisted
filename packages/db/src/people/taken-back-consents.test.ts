import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import {
  UnreadablePersonError,
  asAccountId,
  asPersonId,
  type Person,
  type PersonId,
} from '@unlisted/core';
import { FakePersonFolders, RecordingLogger } from '@unlisted/testing';
import { eq, sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationsFolderFor } from '../migrations.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  START,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  seedAccounts,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';
import { ann, ben, consentBy, newPerson } from './person-repository-contract.js';
import { OLDER_VERSIONS, addToOlder, expectUpgraded, peopleWith } from './test-support.js';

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

/** What the person did, one after the other: agreed, changed a detail, or took the consent back. */
type Step = 'agree' | 'change' | 'stop';
const HISTORIES: readonly (readonly Step[])[] = [
  ['agree', 'stop'],
  ['agree', 'agree', 'stop'],
  ['agree', 'change', 'agree', 'stop'],
  ['agree', 'stop', 'agree', 'stop'],
  ['agree', 'stop', 'agree'],
  ['agree', 'agree', 'stop', 'agree'],
  ['agree', 'change', 'agree', 'stop', 'agree'],
];

/** Does it for a new person. Says in the wording of each consent which one it is, counted from 1. */
async function live(database: TestDatabase, id: PersonId, steps: readonly Step[]): Promise<void> {
  const repository = createPersonRepository(database);
  // The same person again would not be added.
  const profile = { ...newPerson(ann).profile, name: `Example of ${id}` };
  await repository.add(newPerson(id, { profile }));
  let [version, consents] = [1, 0];
  for (const step of steps) {
    if (step === 'agree') {
      const consent = consentBy(owner, { wording: String((consents += 1)) });
      expect(await repository.addConsent(id, version, consent)).toBe(true);
      continue;
    }
    if (step === 'stop') expect(await repository.takeBackConsent(id, takenBack)).toBe(true);
    else {
      const change = { profile: { ...profile, city: `City ${String(version)}` } };
      expect(await repository.changeProfile(id, version, change)).toBe('saved');
    }
    version += 1;
  }
}

/** The consents that nobody has taken back since. */
const stillGiven = (steps: readonly Step[]): readonly string[] =>
  steps.flatMap((step, index) =>
    step === 'agree' && !steps.slice(index).includes('stop')
      ? [String(steps.slice(0, index + 1).filter((earlier) => earlier === 'agree').length)]
      : [],
  );

/** One place in the database, and how to give it another value. */
type Damage = (id: PersonId, value: SQL) => SQL;

const versionOfDetails: Damage = (id, value) =>
  sql`update person set profile_version = ${value} where id = ${id}`;
const versionInConsent =
  (number: number): Damage =>
  (id, value) =>
    sql`update consent set profile_version = ${value} where person_id = ${id} and number = ${number}`;
/** Two of one number are refused, whatever writes them, so nothing is changed then. */
const numberIn =
  (table: 'consent' | 'consent_taken_back', number: number): Damage =>
  (id, value) => {
    const name = sql.identifier(table);
    return sql`update ${name} set number = ${value} where person_id = ${id} and number = ${number}
      and ${value} not in (select number from ${name} where person_id = ${id})`;
  };

/** Every number that there is after these steps. */
const numbersAfter = (steps: readonly Step[]): readonly [string, Damage][] =>
  steps.flatMap((step, index): [string, Damage][] => {
    const number = steps.slice(0, index + 1).filter((earlier) => earlier === 'agree').length;
    if (step === 'stop') {
      return [[`what stop ${String(number)} ended`, numberIn('consent_taken_back', number)]];
    }
    if (step === 'change') return [];
    return [
      [`the version in consent ${String(number)}`, versionInConsent(number)],
      [`the number of consent ${String(number)}`, numberIn('consent', number)],
    ];
  });

const NUMBERS = HISTORIES.flatMap((steps) =>
  [['the version of the details', versionOfDetails] as const, ...numbersAfter(steps)].map(
    ([what, damage]) => ({ history: steps.join(', '), what, steps, damage }),
  ),
);

/** What a number can become: another one that is likely or far away, and what is no number. */
const IN_BOTH: readonly string[] = [
  ...[-1, 0, 1, 2, 3, 4, 5, 1_999_999_998, 1_999_999_999, 2_000_000_000, 2_147_483_647],
  // Not whole, and above the next ones. SQLite keeps them, and Postgres makes them whole.
  ...[12.25, 5000.5],
].map(String);
const ONLY_IN_SQLITE: readonly string[] = [
  ...['9007199254740991', '9223372036854775807', '1.5', '9e999', '-9e999'],
  ...["'marker'", "x'31'"],
];

/** Every case with every value, each as a test of its own. */
const withEach = <Case extends object>(
  cases: readonly Case[],
  values: readonly string[],
): readonly (Case & { readonly value: string })[] =>
  cases.flatMap((given) => values.map((value) => ({ ...given, value })));

const run = ({ dialect, db }: TestDatabase, statement: SQL): Promise<unknown> =>
  attempt(() =>
    (dialect as string) === 'sqlite'
      ? Promise.resolve(db.run(statement))
      : (db as unknown as PostgresDatabase).execute(statement),
  );

/** The databases refuse the damage of these tests, so their triggers and references are off here. */
async function openWithoutProtection(open: () => Promise<TestDatabase>): Promise<TestDatabase> {
  const database = await open();
  await database.db.insert(database.schema.account).values(seedAccounts([owner, helper]));
  if ((database.dialect as string) === 'sqlite') {
    const triggers = database.db.all<{ name: string }>(
      sql`select name from sqlite_master where type = 'trigger'`,
    );
    for (const { name } of triggers) {
      await run(database, sql`drop trigger ${sql.identifier(name)}`);
    }
    await run(database, sql`pragma foreign_keys = off`);
  } else await run(database, sql`set session_replication_role = replica`);
  return database;
}

async function closeWithoutProtection(database: TestDatabase): Promise<void> {
  // The next test has the same session.
  if ((database.dialect as string) !== 'sqlite') {
    await run(database, sql`set session_replication_role = origin`);
  }
  await database.close();
}

async function withoutProtection(
  open: () => Promise<TestDatabase>,
  work: (database: TestDatabase) => Promise<void>,
): Promise<void> {
  const database = await openWithoutProtection(open);
  try {
    await work(database);
  } finally {
    await closeWithoutProtection(database);
  }
}

/**
 * One such database for all tests of the calling `describe`, because opening one takes longer than
 * most of them. The tests stay apart because each has a person of its own. No other test may be in
 * that `describe`: on Postgres, opening another database empties this one.
 */
function sharedWithoutProtection(
  open: () => Promise<TestDatabase>,
): () => { readonly database: TestDatabase; readonly id: PersonId } {
  let database: TestDatabase | undefined;
  let people = 0;
  beforeAll(async () => {
    database = await openWithoutProtection(open);
  });
  afterAll(async () => {
    if (database !== undefined) await closeWithoutProtection(database);
  });
  return () => {
    if (database === undefined) throw new Error('The database has not been opened');
    return { database, id: asPersonId(`person-${String((people += 1))}`) };
  };
}

/** What `People` would get, or that nobody can read it. Nothing is sent in either case. */
async function read(database: TestDatabase, id: PersonId): Promise<Person | 'unreadable'> {
  const answer = await createPersonRepository(database)
    .find(id)
    .catch((error: unknown) => {
      if (error instanceof UnreadablePersonError) return 'unreadable' as const;
      throw error;
    });
  if (answer === undefined) throw new Error('The person is gone');
  return answer;
}

/** Undefined when nothing may be sent. */
async function wordingThatCounts(
  database: TestDatabase,
  id: PersonId,
): Promise<string | undefined> {
  const now = await read(database, id);
  return now === 'unreadable' ? undefined : now.consent?.wording;
}

/** Agrees the way the owner would: after entering the details again, if they have to. */
async function agreeAgain(database: TestDatabase, id: PersonId, wording: string): Promise<void> {
  const repository = createPersonRepository(database);
  const { profile } = newPerson(ann);
  if ((await read(database, id)) === 'unreadable') {
    expect(await repository.replaceUnreadable(id, { profile })).toBe('saved');
  }
  const now = await read(database, id);
  if (now === 'unreadable') throw new Error('Entering the details again did not help');
  expect(await repository.addConsent(id, now.profileVersion, consentBy(owner, { wording }))).toBe(
    true,
  );
}

describe.each([
  ['SQLite', openTestSqlite, [...IN_BOTH, ...ONLY_IN_SQLITE]],
  ['Postgres', openTestPostgres, IN_BOTH],
] as const)(
  '[consent] one damaged value after a consent was taken back, on %s',
  (name, open, values) => {
    describe('with any number', () => {
      const next = sharedWithoutProtection(open);

      it.each(withEach(NUMBERS, values))(
        'never lets one count that was given before, and a new one can be given: $history: $what becomes $value',
        async ({ steps, damage, value }) => {
          const { database, id } = next();
          const repository = createPersonRepository(database);
          await live(database, id, steps);
          expect(await wordingThatCounts(database, id)).toBe(stillGiven(steps)[0]);
          await run(database, damage(id, sql.raw(value)));
          const now = await wordingThatCounts(database, id);
          if (now !== undefined) expect(stillGiven(steps)).toContain(now);
          // Nobody gets stuck, however often they agree and take it back. Of two to the same details, an
          // earlier one can be the last when a number is as high as it can be.
          for (const round of ['A', 'B', 'C']) {
            await agreeAgain(database, id, round);
            const given = round === 'A' ? [round, ...stillGiven(steps)] : [round];
            expect(given).toContain(await wordingThatCounts(database, id));
            expect(await repository.takeBackConsent(id, takenBack)).toBe(true);
            // The person can still be read: the stop has a version that no consent has.
            expect(await read(database, id)).toMatchObject({ consent: undefined });
          }
        },
      );
    });

    const inRecord =
      (column: string, value: SQL): Damage =>
      (id) =>
        sql`update consent_taken_back set ${sql.identifier(column)} = ${value} where person_id = ${id}`;
    const ROWS: readonly [string, Damage][] = [
      ['whose record it is', inRecord('person_id', sql`person_id || '-other'`)],
      ['the record is gone', (id) => sql`delete from consent_taken_back where person_id = ${id}`],
      ['the consents are gone', (id) => sql`delete from consent where person_id = ${id}`],
      [
        'the consent that was ended is gone',
        (id) => sql`delete from consent where person_id = ${id} and number =
          (select max(number) from consent_taken_back where person_id = ${id})`,
      ],
      ...(name === 'Postgres'
        ? []
        : ([
            ['whose record it is, in bytes', inRecord('person_id', sql`cast(person_id as blob)`)],
            ['when it was', inRecord('taken_back_at', sql`'marker'`)],
            ['who did it', inRecord('taken_back_by', sql`x'6d61726b6572'`)],
          ] satisfies [string, Damage][])),
    ];

    describe('with a row that is wrong or gone', () => {
      const next = sharedWithoutProtection(open);
      const cases = ROWS.flatMap(([what, damage]) =>
        HISTORIES.map((steps) => ({ history: steps.join(', '), what, steps, damage })),
      );

      it.each(cases)(
        'never lets one count that was given before: $history: $what',
        async ({ steps, damage }) => {
          const { database, id } = next();
          await live(database, id, steps);
          await run(database, damage(id, sql`null`));
          const now = await wordingThatCounts(database, id);
          if (now !== undefined) expect(stillGiven(steps)).toContain(now);
          await agreeAgain(database, id, 'again');
          expect(await wordingThatCounts(database, id)).toBe('again');
        },
      );
    });

    describe('with any number, and an old screen', () => {
      const next = sharedWithoutProtection(open);
      const steps = ['agree', 'stop'] as const;
      const places = NUMBERS.filter(({ history }) => history === steps.join(', '));

      it.each(withEach(places, values))(
        'does not let the old screen bring it back: $what becomes $value',
        async ({ damage, value }) => {
          const { database, id } = next();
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
          await live(database, id, steps);
          await run(database, damage(id, sql.raw(value)));
          const profile = {
            name: `Example of ${id}`,
            email: 'requests@example.org',
            city: 'Leeds',
            country: 'United Kingdom',
            place: 'uk',
          };
          await people.giveConsent(actor, id, { basedOn: 1, ...consent });
          // Also the empty one of a person who could not be read, from before.
          for (const basedOn of [1, 0]) {
            const result = await people.changeProfile(actor, id, { basedOn, profile, consent });
            // Else nothing would have been asked of the database.
            expect(result).not.toMatchObject({ reason: 'invalid' });
          }
          expect(await wordingThatCounts(database, id)).toBeUndefined();
        },
      );
    });

    it.each([
      ['another consent', sql`7`],
      ...(name === 'Postgres' ? [] : ([['no number', sql`'marker'`]] as const)),
    ] as const)(
      'is named without the value when the history is read, because it would be wrong: %s',
      async (_what, value) => {
        await withoutProtection(open, async (database) => {
          const repository = createPersonRepository(database);
          await live(database, ann, ['agree', 'stop']);
          await live(database, ben, ['agree', 'stop']);
          await run(database, numberIn('consent_taken_back', 1)(ann, value));
          const error: unknown = await repository
            .listConsents(ann)
            .catch((reason: unknown) => reason);
          expect(error).toBeInstanceOf(UnreadablePersonError);
          expect(error).toMatchObject({ personId: ann, column: 'consent_taken_back.number' });
          expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain('marker');
          expect(await repository.listConsents(ben)).toHaveLength(1);
        });
      },
    );

    const CONTRADICTIONS: readonly [string, readonly Step[], Damage, SQL][] = [
      ['the version went back', ['agree', 'stop'], versionOfDetails, sql`1`],
      ['an older consent moved up', ['agree', 'agree', 'stop'], versionInConsent(1), sql`2`],
    ];

    it.each(CONTRADICTIONS)(
      'is named when two numbers contradict each other: %s',
      async (...given) => {
        const [, steps, damage, value] = given;
        await withoutProtection(open, async (database) => {
          await live(database, ann, steps);
          await run(database, damage(ann, value));
          const error: unknown = await createPersonRepository(database)
            .find(ann)
            .catch((reason: unknown) => reason);
          expect(error).toBeInstanceOf(UnreadablePersonError);
          expect(error).toMatchObject({ personId: ann, column: 'person.profile_version' });
        });
      },
    );
  },
);

describe('[consent] a damaged time in SQLite', () => {
  it('is named without the value when the history is read', async () => {
    await withoutProtection(openTestSqlite, async (database) => {
      await live(database, ann, ['agree', 'stop']);
      await run(database, sql`update consent_taken_back set taken_back_at = 'marker'`);
      const error: unknown = await createPersonRepository(database)
        .listConsents(ann)
        .catch((reason: unknown) => reason);
      expect(error).toMatchObject({ personId: ann, column: 'consent_taken_back.taken_back_at' });
      expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain('marker');
    });
  });
});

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
  /** What a new database has. It is the same for every older version, so it is made once. */
  let structureOfNew: unknown;
  beforeAll(async () => {
    await withTempFolder(async (folder) => {
      const { open, structure } = await databaseIn(folder);
      const empty = await open();
      structureOfNew = await structure(empty);
      await empty.close();
    });
  });

  it.each(OLDER_VERSIONS)(
    'from version %i keeps a consent and a share, and gives nobody more than before',
    async (migrations) => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, migrations);
        const { open, run, structure } = await databaseIn(folder);
        const first = await open(older);
        await addToOlder(first, migrations, (statement) => run(first, statement));
        if (dialect === 'sqlite') await first.close();

        const database = await open();
        await expectUpgraded(database, migrations);
        const upgraded = await structure(database);
        await database.close();
        expect(structureOfNew).toEqual(upgraded);
        const triggers = ['consent_taken_back_not_changed', 'consent_taken_back_not_deleted'];
        for (const trigger of triggers) expect(JSON.stringify(upgraded)).toContain(trigger);
      });
    },
  );
});
