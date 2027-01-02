import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import {
  UnreadablePersonError,
  asAccountId,
  asPersonId,
  type ConsentFor,
  type PersonId,
} from '@unlisted/core';
import { FakeClock, FakePersonFolders, RecordingLogger } from '@unlisted/testing';
import { and, eq, sql, type SQL } from 'drizzle-orm';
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
  seedOldAccounts,
  seedOldPeople,
  seedPerson,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';
import { ann, ben, consentBy, newPerson } from './person-repository-contract.js';
import { peopleWith, type RunningApp } from './test-support.js';

/** What the shared contract suite cannot check, because it depends on how people are stored. */

type TestDatabase = Awaited<ReturnType<typeof openTestSqlite>>;

const owner = asAccountId('account-owner');
const emptyPostgres = sharedPostgres();
/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

/** The work as a promise: one database answers at once, and the other later. */
const attempt = async (work: () => PromiseLike<unknown>): Promise<unknown> => work();

describe.each([
  ['SQLite', openTestSqlite],
  ['Postgres', openTestPostgres],
])('[consent] a stored consent on %s', (_name, open) => {
  async function withAnn(run: (database: TestDatabase) => Promise<void>): Promise<void> {
    const database = await open();
    await database.db.insert(database.schema.account).values(seedAccounts([owner]));
    await createPersonRepository(database).add(newPerson(ann, { consent: consentBy(owner) }));
    try {
      await run(database);
    } finally {
      await database.close();
    }
  }

  it('is still known when old audit entries are removed', async () => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      const entry = { id: 'audit-1', personId: ann, accountId: owner, action: 'consent_given' };
      await db.insert(schema.auditEvent).values({ ...entry, details: {}, occurredAt: START });
      await db.delete(schema.auditEvent);
      expect((await createPersonRepository(database).find(ann))?.consent).toEqual({
        ...consentBy(owner),
        profileVersion: 1,
      });
    });
  });

  it('cannot be changed or replaced, whatever writes to the database', async () => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      const before = await createPersonRepository(database).listConsents(ann);
      const changed = { wording: 'Another text' };
      await expect(attempt(() => db.update(schema.consent).set(changed))).rejects.toThrow();
      const [row] = await db.select().from(schema.consent);
      if (row === undefined) throw new Error('The consent is gone');
      const again = { ...row, ...changed };
      await expect(attempt(() => db.insert(schema.consent).values(again))).rejects.toThrow();
      await expect(
        attempt(() =>
          db
            .insert(schema.consent)
            .values(again)
            .onConflictDoUpdate({
              target: [schema.consent.personId, schema.consent.number],
              set: changed,
            }),
        ),
      ).rejects.toThrow();
      if ((database.dialect as string) === 'sqlite') {
        const replace = sql`insert or replace into consent select person_id, number, 1, 'x', 1, 'self', 'x' from consent`;
        await expect(attempt(() => Promise.resolve(db.run(replace)))).rejects.toThrow();
      }
      expect(await createPersonRepository(database).listConsents(ann)).toEqual(before);
    });
  });

  it('goes only together with the person, whatever writes to the database', async () => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      const { consent, person } = schema;
      const repository = createPersonRepository(database);
      await repository.add(newPerson(ben, { consent: consentBy(owner) }));
      await repository.addConsent(ann, 1, consentBy(owner, { wording: 'Another text' }));
      const last = and(eq(consent.personId, ann), eq(consent.number, 2));
      await expect(attempt(() => db.delete(consent).where(last))).rejects.toThrow();
      await expect(attempt(() => db.delete(consent))).rejects.toThrow();
      expect(await repository.listConsents(ann)).toHaveLength(2);

      await db.delete(person).where(eq(person.id, ann));
      expect(await db.select({ personId: consent.personId }).from(consent)).toEqual([
        { personId: ben },
      ]);
      // Everybody at once, as a removal of old people may do it.
      await db.delete(person);
      expect(await db.select().from(consent)).toEqual([]);
    });
  });

  it('never counts for other details after a repair, also when the version of the details went back', async () => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      const { person } = schema;
      const repository = createPersonRepository(database);
      const { profile } = newPerson(ann);
      const moved = { profile: { ...profile, city: 'Perth' }, consent: consentBy(owner) };
      expect(await repository.changeProfile(ann, 1, moved)).toBe('saved');
      const notAList = sql`'5'`;
      await db.update(person).set({ profileVersion: 1, otherEmails: notAList });

      const other = { profile: { ...profile, city: 'Darwin' } };
      expect(await repository.replaceUnreadable(ann, other)).toBe('saved');
      expect(await repository.find(ann)).toMatchObject({ profileVersion: 3, consent: undefined });
    });
  });

  it('never counts for other details when only the version of the details went back and there is a consent to the later ones', async () => {
    await withAnn(async (database) => {
      const repository = createPersonRepository(database);
      const { profile } = newPerson(ann);
      const moved = { profile: { ...profile, city: 'Perth' }, consent: consentBy(owner) };
      expect(await repository.changeProfile(ann, 1, moved)).toBe('saved');
      await database.db.update(database.schema.person).set({ profileVersion: 1 });
      expect(await repository.find(ann)).toMatchObject({ profileVersion: 1, consent: undefined });

      const other = { profile: { ...profile, city: 'Darwin' } };
      expect(await repository.changeProfile(ann, 1, other)).toBe('saved');
      expect(await repository.find(ann)).toMatchObject({ profileVersion: 3, consent: undefined });
      const again = consentBy(owner, { wording: 'Once more' });
      expect(await repository.addConsent(ann, 3, again)).toBe(true);
      expect((await repository.find(ann))?.consent).toEqual({ ...again, profileVersion: 3 });
    });
  });

  // Both databases can store these. One that the app can never have reached is damage.
  it.each([
    [-2_147_483_648, 'can be read'],
    [0, 'can be read'],
    [1_999_999_999, 'can be read'],
    [2_000_000_000, 'is damaged'],
    [2_147_483_646, 'is damaged'],
    [2_147_483_647, 'is damaged'],
  ])('with the number %d leaves room for the next ones: the person %s', async (number, state) => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      const given = { ...consentBy(owner), personId: ann, number, profileVersion: 1 };
      await db.insert(schema.consent).values(given);
      const repository = createPersonRepository(database);
      const profile = { ...newPerson(ann).profile, city: 'Perth' };
      if (state === 'is damaged') {
        await expect(repository.find(ann)).rejects.toMatchObject({ column: 'consent.number' });
        expect(await repository.replaceUnreadable(ann, { profile })).toBe('saved');
      } else {
        expect((await repository.find(ann))?.consent).toMatchObject({ profileVersion: 1 });
        expect(await repository.changeProfile(ann, 1, { profile })).toBe('saved');
      }
      expect(await repository.find(ann)).toMatchObject({ profileVersion: 2, consent: undefined });
      for (const wording of ['First', 'Second', 'Third']) {
        const consent = consentBy(owner, { wording });
        expect(await repository.addConsent(ann, 2, consent)).toBe(true);
        expect((await repository.find(ann))?.consent).toEqual({ ...consent, profileVersion: 2 });
      }
    });
  });

  it('with a number that leaves room for one more still lets every later one count', async () => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      const number = 1_999_999_998;
      const given = { ...consentBy(owner), personId: ann, number, profileVersion: 1 };
      await db.insert(schema.consent).values(given);
      const repository = createPersonRepository(database);
      const { profile } = newPerson(ann);
      for (const [version, city] of [
        [1, 'Hobart'],
        [2, 'Perth'],
        [3, 'Darwin'],
      ] as const) {
        const change = { profile: { ...profile, city } };
        if (version > 1)
          expect(await repository.changeProfile(ann, version - 1, change)).toBe('saved');
        for (const wording of ['First', 'Second', 'Third']) {
          expect(await repository.addConsent(ann, version, consentBy(owner, { wording }))).toBe(
            true,
          );
          expect((await repository.find(ann))?.consent).toMatchObject({ profileVersion: version });
        }
      }
      expect(await repository.listConsents(ann)).toHaveLength(2 + 9);
    });
  });

  it.each([1_999_999_999, 2_147_483_646, 2_147_483_647])(
    'for the version %d of the details leaves room for the next changes',
    async (profileVersion) => {
      await withAnn(async (database) => {
        const { db, schema } = database;
        const given = { ...consentBy(owner), personId: ann, number: 2, profileVersion };
        await db.insert(schema.consent).values(given);
        const repository = createPersonRepository(database);
        const { profile } = newPerson(ann);
        const seen = new Set([1, profileVersion]);
        for (const city of ['Perth', 'Darwin', 'Hobart']) {
          const { profileVersion: basedOn = 0 } = (await repository.find(ann)) ?? {};
          const change = { profile: { ...profile, city }, consent: consentBy(owner) };
          expect(await repository.changeProfile(ann, basedOn, change)).toBe('saved');
          const now = await repository.find(ann);
          expect(now).toMatchObject({ profile: { city }, consent: { givenBy: owner } });
          expect(seen).not.toContain(now?.profileVersion);
          seen.add(now?.profileVersion ?? 0);
        }
      });
    },
  );

  it('that cannot be saved leaves no person, and no change of one', async () => {
    await withAnn(async (database) => {
      const repository = createPersonRepository(database);
      const before = await repository.find(ann);
      const wrong = consentBy(owner, { givenFor: 'marker' as ConsentFor });
      const other = { ...newPerson(ben).profile, name: 'Marker' };
      await expect(repository.add(newPerson(ben, { consent: wrong }))).rejects.toThrow();
      await expect(
        repository.changeProfile(ann, 1, { profile: other, consent: wrong }),
      ).rejects.toThrow();
      expect(await repository.find(ben)).toBeUndefined();
      expect(await repository.find(ann)).toEqual(before);
    });
  });

  it('[isolation-rule-2] is in no error, and neither are the details of a person', async () => {
    await withAnn(async (database) => {
      const repository = createPersonRepository(database);
      const profile = {
        name: 'Marker Name',
        email: 'marker@example.org',
        otherEmails: ['marker@example.net'],
        city: 'Marker City',
        place: 'marker_place',
      };
      const consent = consentBy(owner, { wording: 'Marker text' });
      const added = newPerson(ben, { displayName: 'Marker', profile, consent });
      const wrong = { ...consent, givenFor: 'marker' as ConsentFor };
      const failures = [
        () => repository.add({ ...added, owner: asAccountId('account-marker') }),
        () => repository.add({ ...added, id: ann }),
        () => repository.add({ ...added, consent: wrong }),
        () => repository.addConsent(ann, 1, wrong),
        () => createKnownPeople(database, APP.clock).recordFolder(ben),
      ];
      for (const failure of failures) {
        const error: unknown = await failure().catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(Error);
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toMatch(/marker/i);
      }
    });
  });

  it('[isolation-rule-1] keeps the time when the folder was first recorded', async () => {
    await withAnn(async (database) => {
      const clock = new FakeClock(START);
      const known = createKnownPeople(database, clock);
      await known.recordFolder(ann);
      clock.advanceMs(60_000);
      await known.recordFolder(ann);
      const { person } = database.schema;
      expect(await database.db.select({ madeAt: person.folderMadeAt }).from(person)).toEqual([
        { madeAt: START },
      ]);
    });
  });

  it('[people] reads a choice of a later version as the one that sends least', async () => {
    await withAnn(async (database) => {
      const { db, schema } = database;
      await db
        .update(schema.person)
        .set({ reviewMode: 'send_all', startingSet: 'everything' as 'all' });
      expect(await createPersonRepository(database).find(ann)).toMatchObject({
        reviewMode: 'every_batch',
        startingSet: 'people-search',
      });
    });
  });
});

describe('[people] a damaged value in SQLite, which stores any text in any column', () => {
  const consentWith = (values: SQL): SQL =>
    sql`insert into consent (person_id, number, profile_version, given_by, given_at, given_for, wording) values (${ann}, 2, ${values}, 'self', 'x')`;
  const inPerson = (column: string): SQL =>
    sql`update person set ${sql.identifier(column)} = 'marker {' where id = ${ann}`;

  async function withDamaged(
    damage: SQL,
    run: (database: TestDatabase) => Promise<void>,
  ): Promise<void> {
    const database = await openTestSqlite();
    try {
      await database.db.insert(database.schema.account).values(seedAccounts([owner]));
      const repository = createPersonRepository(database);
      await repository.add(newPerson(ann, { consent: consentBy(owner) }));
      await repository.add(newPerson(ben));
      database.db.run(damage);
      await run(database);
    } finally {
      await database.close();
    }
  }

  it.each([
    ['person.other_emails', inPerson('other_emails')],
    ['person.reply_only', inPerson('reply_only')],
    ['person.work_contacts', inPerson('work_contacts')],
    ['person.profile_version', inPerson('profile_version')],
    ['consent.given_at', consentWith(sql`1, 'account-owner', 'marker'`)],
  ])(
    'in %s is named without the value, and entering the details again repairs it',
    async (column, damage) => {
      await withDamaged(damage, async (database) => {
        const repository = createPersonRepository(database);
        const error: unknown = await repository.find(ann).catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(UnreadablePersonError);
        expect(error).toMatchObject({ personId: ann, column });
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain('marker');
        expect(await repository.find(ben)).toMatchObject({ id: ben, profileVersion: 1 });

        const { profile } = newPerson(ann);
        expect(await repository.replaceUnreadable(ann, { profile })).toBe('saved');
        expect(await repository.find(ann)).toMatchObject({
          profile,
          profileVersion: 2,
          consent: undefined,
        });
        expect(await repository.addConsent(ann, 2, consentBy(owner))).toBe(true);
        expect((await repository.find(ann))?.consent).toEqual({
          ...consentBy(owner),
          profileVersion: 2,
        });
      });
    },
  );

  it('[consent] in the number of the details never makes an earlier consent count again', async () => {
    // The highest number that is still known, and one that is no number.
    const later = consentWith(sql`7, 'account-owner', 1`);
    await withDamaged(later, async (database) => {
      const { db } = database;
      db.run(
        sql`insert into consent select person_id, 3, 'marker', given_by, 1, given_for, wording from consent where number = 1`,
      );
      db.run(inPerson('profile_version'));
      const repository = createPersonRepository(database);
      await repository.replaceUnreadable(ann, { profile: newPerson(ann).profile });
      expect(await repository.find(ann)).toMatchObject({ profileVersion: 8, consent: undefined });
    });
  });

  it.each([
    ['a part of one', sql`1.5`],
    ['less than nothing', sql`-3`],
    ['no end', sql`9e999`],
    ['a number that cannot go up by one', sql`9007199254740992`],
  ])(
    '[consent] in the number of the details is named, and repaired: %s',
    async (_what, version) => {
      await withDamaged(sql`update person set profile_version = ${version}`, async (database) => {
        const repository = createPersonRepository(database);
        const error: unknown = await repository.find(ann).catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(UnreadablePersonError);
        expect(error).toMatchObject({ personId: ann, column: 'person.profile_version' });
        const change = { profile: newPerson(ann).profile, consent: consentBy(owner) };
        expect(await repository.replaceUnreadable(ann, change)).toBe('saved');
        expect(await repository.find(ann)).toMatchObject({
          profileVersion: 2,
          consent: { profileVersion: 2 },
        });
      });
    },
  );

  /** None of them is a number that another one can follow. */
  const NUMBERS: readonly [string, SQL][] = [
    ['a text', sql`'marker'`],
    ['bytes', sql`x'6d61726b6572'`],
    ['a number that is too large', sql`9223372036854775807`],
    ['no end', sql`9e999`],
    ['a number just below what can be counted', sql`9007199254740990`],
    ['a part of one', sql`2.5`],
  ];
  /** They are below any other, so a consent with another number is the last one all the same. */
  const TOO_LOW: readonly [string, SQL][] = [
    ['no end below', sql`-9e999`],
    ['far below nothing', sql`-1.5e300`],
  ];
  const consentNumbered = (number: SQL): SQL =>
    sql`insert into consent (person_id, number, profile_version, given_by, given_at, given_for, wording) values (${ann}, ${number}, 1, 'account-owner', 1, 'self', 'x')`;

  it.each(NUMBERS)(
    '[consent] in the number of the consent to these details is named, and repaired: %s',
    async (_what, number) => {
      await withDamaged(consentNumbered(number), async (database) => {
        const repository = createPersonRepository(database);
        const error: unknown = await repository.find(ann).catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(UnreadablePersonError);
        expect(error).toMatchObject({ personId: ann, column: 'consent.number' });
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain('marker');

        const consent = consentBy(owner, { wording: 'With the repair' });
        const { profile } = newPerson(ann);
        expect(await repository.replaceUnreadable(ann, { profile, consent })).toBe('saved');
        expect((await repository.find(ann))?.consent).toEqual({ ...consent, profileVersion: 2 });
        const again = consentBy(owner, { wording: 'Once more' });
        expect(await repository.addConsent(ann, 2, again)).toBe(true);
        expect((await repository.find(ann))?.consent).toEqual({ ...again, profileVersion: 2 });
      });
    },
  );

  it.each([...NUMBERS, ...TOO_LOW])(
    '[consent] in the number of the only consent there was does not matter once there are other details: %s',
    async (_what, number) => {
      const database = await openTestSqlite();
      try {
        await database.db.insert(database.schema.account).values(seedAccounts([owner]));
        const repository = createPersonRepository(database);
        await repository.add(newPerson(ann));
        database.db.run(consentNumbered(number));
        const profile = { ...newPerson(ann).profile, city: 'Perth' };
        expect(await repository.changeProfile(ann, 1, { profile })).toBe('saved');
        expect(await repository.find(ann)).toMatchObject({ consent: undefined });
        for (const wording of ['First', 'Second']) {
          const consent = consentBy(owner, { wording });
          expect(await repository.addConsent(ann, 2, consent)).toBe(true);
          expect((await repository.find(ann))?.consent).toEqual({ ...consent, profileVersion: 2 });
        }
      } finally {
        await database.close();
      }
    },
  );

  it('[consent] in both numbers of a consent is not in the way of the next ones', async () => {
    const both = sql`insert into consent (person_id, number, profile_version, given_by, given_at, given_for, wording) values (${ann}, 'marker', 'marker', 'account-owner', 1, 'self', 'x')`;
    await withDamaged(both, async (database) => {
      const repository = createPersonRepository(database);
      expect(await repository.find(ann)).toMatchObject({ consent: { profileVersion: 1 } });
      for (const wording of ['First', 'Second']) {
        const consent = consentBy(owner, { wording });
        expect(await repository.addConsent(ann, 1, consent)).toBe(true);
        expect((await repository.find(ann))?.consent).toEqual({ ...consent, profileVersion: 1 });
      }
    });
  });

  it('[consent] is named when only an earlier consent has it', async () => {
    const earlier = consentWith(sql`1, 'account-owner', 'marker'`);
    await withDamaged(earlier, async (database) => {
      const repository = createPersonRepository(database);
      await repository.addConsent(ann, 1, consentBy(owner));
      expect(await repository.find(ann)).toMatchObject({ consent: { profileVersion: 1 } });
      const error: unknown = await repository.listConsents(ann).catch((reason: unknown) => reason);
      expect(error).toMatchObject({ personId: ann, column: 'consent.given_at' });
      expect(error).toBeInstanceOf(UnreadablePersonError);
    });
  });

  it('[isolation-rule-1] in the time of the folder still says that there was one, and hides nobody', async () => {
    await withDamaged(inPerson('folder_made_at'), async (database) => {
      const repository = createPersonRepository(database);
      const known = createKnownPeople(database, APP.clock);
      expect(await repository.find(ann)).toMatchObject({ id: ann, profileVersion: 1 });
      expect(await known.folderStatus(ann)).toBe('made');
      expect(await repository.listWithoutFolder()).toEqual([ben]);
      expect(await repository.removeWithoutFolder(ann)).toBe(false);
    });
  });

  it('in a name does not stop the account from adding and correcting others', async () => {
    const bytes = sql`update person set full_name = x'6d61726b6572', email = x'00' where id = ${ann}`;
    await withDamaged(bytes, async (database) => {
      const repository = createPersonRepository(database);
      const cleo = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');
      const profile = { ...newPerson(ann).profile, name: 'Cleo Example' };
      const add = (id: PersonId): Promise<PersonId> => repository.add(newPerson(id, { profile }));
      expect(await add(cleo)).toBe(cleo);
      expect(await add(asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d6'))).toBe(cleo);
      expect(await repository.changeProfile(ben, 1, { profile, owner })).toEqual({ sameAs: cleo });
    });
  });

  it('is told apart from a database that does not answer', async () => {
    await withDamaged(inPerson('other_emails'), async (database) => {
      const repository = createPersonRepository(database);
      database.db.run(sql`alter table consent rename to marker`);
      const error: unknown = await repository.find(ann).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnreadablePersonError);
    });
  });
});

describe('[isolation-rule-2] damage in who may see a person', () => {
  const helper = asAccountId('account-helper');
  const viewer = asAccountId('account-viewer');
  const cleo = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');

  /**
   * Ann and Ben are the owner's, and shared with the helper. Cleo is the helper's own. The database
   * refuses this damage, so its checks are off, as when something else writes to the file.
   */
  async function withShared(
    damage: SQL,
    run: (database: TestDatabase, app: Pick<RunningApp, 'people' | 'logger'>) => Promise<void>,
  ): Promise<void> {
    const database = await openTestSqlite();
    try {
      const { db, schema } = database;
      await db.insert(schema.account).values(seedAccounts([owner, helper, viewer]));
      const repository = createPersonRepository(database);
      await repository.add(newPerson(ann, { consent: consentBy(owner) }));
      await repository.add(newPerson(ben));
      await repository.add(newPerson(cleo, { owner: helper }));
      await createKnownPeople(database, APP.clock).recordFolder(ann);
      await db.insert(schema.personAccess).values([
        { personId: ann, accountId: helper, rights: 'manage' },
        { personId: ann, accountId: viewer, rights: 'view' },
        { personId: ben, accountId: helper, rights: 'view' },
      ]);
      db.run(sql`pragma foreign_keys = off`);
      db.run(sql`pragma ignore_check_constraints = on`);
      db.run(damage);
      const folders = new FakePersonFolders(createKnownPeople(database, APP.clock));
      const logger = new RecordingLogger();
      await run(database, {
        people: peopleWith({ database, repository, folders, logger }),
        logger,
      });
    } finally {
      await database.close();
    }
  }

  const BYTES_IN_ID = sql`update person set id = cast(id as blob) where id = ${ann}`;
  const BYTES_IN_OWNER = sql`update person set owner_account_id = cast(owner_account_id as blob) where id = ${ann}`;
  const rightOf = (accountId: string, right: SQL): SQL =>
    sql`insert or replace into person_access (person_id, account_id, rights) values (${ann}, ${accountId}, ${right})`;
  const BYTES = sql`cast('manage' as blob)`;

  it.each([
    ['the id', BYTES_IN_ID, 'person.id', [owner, helper, viewer]],
    ['the owner', BYTES_IN_OWNER, 'person.owner_account_id', [owner, helper, viewer]],
    ['the right', rightOf(helper, BYTES), 'person_access.rights', [helper]],
    ['an unknown right', rightOf(helper, sql`'owner'`), 'person_access.rights', [helper]],
    [
      'a right with the name of something that every object has',
      rightOf(helper, sql`'constructor'`),
      'person_access.rights',
      [helper],
    ],
    ["a right of the owner's own", rightOf(owner, BYTES), 'person_access.rights', [owner]],
  ])(
    'hides nobody else, and is in the log without a value: %s',
    async (_what, damage, column, hidden: readonly string[]) => {
      await withShared(damage, async (database, { people, logger }) => {
        const repository = createPersonRepository(database);
        for (const [accountId, others] of [
          [owner, [ben]],
          [helper, [ben, cleo]],
          [viewer, []],
        ] as const) {
          const isHidden = hidden.includes(accountId);
          const ids = isHidden ? others : [ann, ...others];
          const leftOut = isHidden ? [column] : [];
          expect(await repository.listFor(accountId)).toEqual({ ids, leftOut });

          const actor = { accountId, role: 'user' } as const;
          logger.entries.length = 0;
          const list = await people.list(actor);
          expect(list.people.map(({ id }) => id)).toEqual(ids);
          expect(list.unreadable).toEqual([]);
          await people.list(actor);
          expect(logger.entries.map(({ level, fields }) => ({ level, fields }))).toEqual(
            isHidden ? [{ level: 'error', fields: { people: 1, column } }] : [],
          );
        }
      });
    },
  );

  it.each([
    ['the id', BYTES_IN_ID, [owner, helper, viewer]],
    ['the owner', BYTES_IN_OWNER, [owner, helper, viewer]],
    ['the right', rightOf(helper, BYTES), [helper]],
  ])('opens the person for nobody whom it concerns: %s', async (_what, damage, hidden) => {
    await withShared(damage, async (_database, { people }) => {
      for (const accountId of hidden) {
        const actor = { accountId, role: 'user' } as const;
        const opened = await people.find(actor, ann).catch(() => 'refused' as const);
        expect(opened === 'refused' || !opened.ok).toBe(true);
      }
    });
  });

  it("does not take a person from the owner for a right of the owner's own that the app does not know", async () => {
    await withShared(rightOf(owner, sql`'marker'`), async (_database, { people, logger }) => {
      const list = await people.list({ accountId: owner, role: 'user' });
      expect(list.people.map(({ id }) => id)).toEqual([ann, ben]);
      expect(logger.entries).toEqual([]);
    });
  });

  it('is a right that the app does not know on Postgres as well', async () => {
    const database = await openTestPostgres();
    try {
      const { db, schema } = database;
      await db.insert(schema.account).values(seedAccounts([owner, helper]));
      const repository = createPersonRepository(database);
      await repository.add(newPerson(ann));
      await repository.add(newPerson(ben, { owner: helper }));
      await (db as unknown as PostgresDatabase).execute(
        sql`alter table person_access drop constraint person_access_rights_check`,
      );
      const rights = 'marker' as 'view';
      await db.insert(schema.personAccess).values({ personId: ann, accountId: helper, rights });
      const leftOut = ['person_access.rights'];
      expect(await repository.listFor(helper)).toEqual({ ids: [ben], leftOut });
      expect(await repository.listFor(owner)).toEqual({ ids: [ann], leftOut: [] });
    } finally {
      await database.close();
    }
  });

  it('in an id does not stop the account from adding and correcting others', async () => {
    await withShared(BYTES_IN_ID, async (database) => {
      const repository = createPersonRepository(database);
      const dora = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d6');
      const moved = { profile: { ...newPerson(ben).profile, city: 'Perth' }, owner };
      expect(await repository.changeProfile(ben, 1, moved)).toBe('saved');
      // Nobody can open the damaged one again, so the same person can be added once more.
      expect(await repository.add(newPerson(dora, { profile: newPerson(ann).profile }))).toBe(dora);
      const same = { profile: newPerson(ann).profile, owner };
      expect(await repository.changeProfile(ben, 2, same)).toEqual({ sameAs: dora });
    });
  });

  it('[isolation-rule-1] in an id does not stop a start, or the folders of others', async () => {
    await withShared(BYTES_IN_ID, async (database) => {
      const repository = createPersonRepository(database);
      expect(await createKnownPeople(database, APP.clock).hasAnyFolder()).toBe(true);
      expect(await repository.listWithoutFolder()).toEqual([ben, cleo]);
      const other = sql`update person set id = cast(id as blob) where id = ${ben}`;
      database.db.run(other);
      expect(await repository.listWithoutFolder()).toEqual([cleo]);
    });
  });
});

/** How many migrations version 0002 has. */
const BEFORE_PEOPLE = 3;
const old = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c99');
/** Names the columns, and only those that there were. */
const OLD_PERSON = sql`
  insert into person (id, owner_account_id, display_name, jurisdiction, review_mode, autopilot, status)
  values (${old}, ${owner}, 'Old Example', 'australia', 'every_batch', false, 'active')`;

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
] as const)(
  '[migrations] a person from before there were details, on %s',
  (dialect, databaseIn) => {
    it('is kept, needs details and a consent, and gets a folder', async () => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, BEFORE_PEOPLE);
        const { open, run, structure } = await databaseIn(folder);
        const first = await open(older);
        await run(first, seedOldAccounts([owner], dialect));
        await run(first, OLD_PERSON);
        if (dialect === 'sqlite') await first.close();

        const database = await open();
        const repository = createPersonRepository(database);
        expect(await repository.find(old)).toEqual({
          id: old,
          displayName: 'Old Example',
          startingSet: 'people-search',
          workContacts: false,
          reviewMode: 'every_batch',
          profile: undefined,
          profileVersion: 0,
          consent: undefined,
          isSetUp: false,
          sendsByHand: false,
        });
        expect(await repository.listWithoutFolder()).toEqual([old]);
        const [row] = await database.db.select().from(database.schema.person);
        expect(row).toMatchObject({
          jurisdiction: 'australia',
          status: 'active',
          autopilot: false,
        });

        // Nobody can agree before there is something to agree to.
        expect(await repository.addConsent(old, 0, consentBy(owner))).toBe(false);
        const { profile } = newPerson(ann);
        // The place of the row is in no details, so nobody was told a number of companies for it.
        expect(profile.place).toBe(row?.jurisdiction);
        const wider = { startingSet: 'all', workContacts: true } as const;
        expect(await repository.changeSettings(old, wider, 0)).toBe(true);
        expect(await repository.changeProfile(old, 0, { profile, consent: consentBy(owner) })).toBe(
          'saved',
        );
        expect(await repository.find(old)).toMatchObject({
          displayName: 'Old Example',
          startingSet: 'people-search',
          workContacts: false,
          profile,
          profileVersion: 1,
          consent: { profileVersion: 1 },
        });
        const upgraded = await structure(database);
        await database.close();

        await withTempFolder(async (another) => {
          const fresh = await databaseIn(another);
          const empty = await fresh.open();
          expect(await fresh.structure(empty)).toEqual(upgraded);
          for (const trigger of ['consent_not_changed', 'consent_not_deleted']) {
            expect(JSON.stringify(upgraded)).toContain(trigger);
          }
          await empty.close();
        });
      });
    });
  },
);

const { entries } = await readJournal(migrationsFolderFor('sqlite'));
/** How many migrations there were before the app remembered who sends every letter by hand. */
const BEFORE_BY_HAND = entries.findIndex(({ tag }) => tag.endsWith('_sends_by_hand'));

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)(
  '[migrations] [mailbox] people from before the app remembered who sends by hand, on %s',
  (dialect, databaseIn) => {
    it('have chosen nothing, also when they finished the set-up and have no mailbox', async () => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, BEFORE_BY_HAND);
        const { open, run } = await databaseIn(folder);
        const first = await open(older);
        await run(first, seedOldAccounts([owner], dialect));
        // One finished it without a mailbox, or took it away since: nothing that is stored says which.
        const people = [ann, ben].map((id) => seedPerson(id, owner));
        await run(
          first,
          seedOldPeople(
            people.map((each, at) => (at === 0 ? { ...each, status: 'set-up' } : each)),
          ),
        );
        if (dialect === 'sqlite') await first.close();

        const database = await open();
        const repository = createPersonRepository(database);
        expect(await repository.find(ann)).toMatchObject({ isSetUp: true, sendsByHand: false });
        expect(await repository.find(ben)).toMatchObject({ isSetUp: false, sendsByHand: false });
        expect(await repository.rememberByHand(ann, true)).toBe(true);
        expect((await repository.find(ann))?.sendsByHand).toBe(true);
        expect((await repository.find(ben))?.sendsByHand).toBe(false);
        // The version of the app from before refuses it, as any newer database.
        if (dialect === 'sqlite') await database.close();
        await expect(open(older)).rejects.toMatchObject({ problemCode: 'START-16' });
        if (dialect === 'postgres') await database.close();
      });
    });
  },
);
