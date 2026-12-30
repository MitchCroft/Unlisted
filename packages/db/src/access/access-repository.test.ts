import { AccessService, asAccountId, asPersonId } from '@unlisted/core';
import { FakeAccessRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';
import {
  CONTRACT_ACCOUNTS,
  describeAccessRepositoryContract,
  type AccessRepositoryHarness,
} from './access-repository-contract.js';

const emptyPostgres = sharedPostgres();

describeAccessRepositoryContract('FakeAccessRepository', () => {
  const repository = new FakeAccessRepository();
  return Promise.resolve({
    repository,
    addPerson: (personId, owner) => {
      repository.addPerson(personId, owner);
      return Promise.resolve();
    },
    grant: (personId, accountId, right) => {
      repository.grant(personId, accountId, right);
      return Promise.resolve();
    },
    permit: (personId, accountId, permission) => {
      repository.permit(personId, accountId, permission);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  });
});

describeAccessRepositoryContract('SQLite', async (): Promise<AccessRepositoryHarness> => {
  const { db, schema, accessRepository, close } = await openTestSqlite();
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  return {
    repository: accessRepository,
    addPerson: async (personId, owner) => {
      await db.insert(schema.person).values(seedPerson(personId, owner));
    },
    grant: async (personId, accountId, rights) => {
      await db.insert(schema.personAccess).values({ personId, accountId, rights });
    },
    permit: async (personId, accountId, permission) => {
      await db.insert(schema.personPermission).values({ personId, accountId, permission });
    },
    close,
  };
});

describeAccessRepositoryContract('Postgres', async (): Promise<AccessRepositoryHarness> => {
  const { db, schema, accessRepository, close } = await preparePostgres(
    connectPglite(await emptyPostgres()),
    APP,
  );
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  return {
    repository: accessRepository,
    addPerson: async (personId, owner) => {
      await db.insert(schema.person).values(seedPerson(personId, owner));
    },
    grant: async (personId, accountId, rights) => {
      await db.insert(schema.personAccess).values({ personId, accountId, rights });
    },
    permit: async (personId, accountId, permission) => {
      await db.insert(schema.personPermission).values({ personId, accountId, permission });
    },
    close,
  };
});

/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

describe.each([
  ['SQLite', openTestSqlite],
  ['Postgres', openTestPostgres],
])('[isolation-rule-2] a permission that is stored on %s', (_name, open) => {
  const [alice = '', bob = '', carol = ''] = CONTRACT_ACCOUNTS;
  const person = 'person-1';
  type TestDatabase = Awaited<ReturnType<typeof open>>;

  /** Alice's person, whom Bob may see and whose consent he may take back. */
  async function withShare(run: (database: TestDatabase) => Promise<void>): Promise<void> {
    const database = await open();
    const { db, schema } = database;
    await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
    await db.insert(schema.person).values(seedPerson(asPersonId(person), asAccountId(alice)));
    const share = { personId: person, accountId: bob };
    await db.insert(schema.personAccess).values({ ...share, rights: 'view' });
    await db.insert(schema.personPermission).values({ ...share, permission: 'take-back-consent' });
    try {
      await run(database);
    } finally {
      await database.close();
    }
  }

  it('goes with the share, with the account and with the person', async () => {
    for (const table of ['personAccess', 'account', 'person'] as const) {
      await withShare(async ({ db, schema, accessRepository }) => {
        if (table === 'personAccess') await db.delete(schema.personAccess);
        else if (table === 'account')
          await db.delete(schema.account).where(eq(schema.account.id, bob));
        else await db.delete(schema.person);
        expect(await db.select().from(schema.personPermission)).toEqual([]);
        if (table !== 'personAccess') return;
        // Shared again, it starts without.
        await db
          .insert(schema.personAccess)
          .values({ personId: person, accountId: bob, rights: 'manage' });
        expect(await accessRepository.findGrant(asPersonId(person), asAccountId(bob))).toEqual({
          right: 'manage',
          permissions: [],
        });
      });
    }
  });

  it('stays when the right of the same share changes', async () => {
    await withShare(async ({ db, schema, accessRepository }) => {
      await db.update(schema.personAccess).set({ rights: 'manage' });
      expect(await accessRepository.findGrant(asPersonId(person), asAccountId(bob))).toEqual({
        right: 'manage',
        permissions: ['take-back-consent'],
      });
    });
  });

  it('cannot be there without a share', async () => {
    await withShare(async ({ db, schema }) => {
      const permission = 'take-back-consent';
      const alone = { personId: person, accountId: carol, permission };
      await expect(
        (async () => {
          await db.insert(schema.personPermission).values(alone);
        })(),
      ).rejects.toThrow();
    });
  });
});

describe('[isolation-rule-2] a damaged permission in SQLite, which stores anything in any column', () => {
  const [alice = '', bob = ''] = CONTRACT_ACCOUNTS;
  const person = asPersonId('person-1');

  it.each([
    ['bytes that spell the same', "permission = cast('take-back-consent' as blob)"],
    ['a number', 'permission = 1'],
    ['another person', "person_id = 'person-2'"],
    ['bytes for the person', 'person_id = cast(person_id as blob)'],
    ['bytes for the account', 'account_id = cast(account_id as blob)'],
  ])('gives nothing, and takes nothing of the right: %s', async (_what, damage) => {
    const { db, schema, accessRepository, close } = await openTestSqlite();
    try {
      await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
      await db.insert(schema.person).values(seedPerson(person, asAccountId(alice)));
      const share = { personId: person, accountId: bob };
      await db.insert(schema.personAccess).values({ ...share, rights: 'view' });
      await db
        .insert(schema.personPermission)
        .values({ ...share, permission: 'take-back-consent' });
      const access = new AccessService(accessRepository);
      const helper = { accountId: asAccountId(bob), role: 'user' } as const;
      const granted = { allowed: true, via: 'grant' };
      expect(await access.authorise(helper, person, 'take-back-consent')).toEqual(granted);

      db.run(sql`pragma foreign_keys = off`);
      db.run(sql.raw(`update person_permission set ${damage}`));
      expect(await access.authorise(helper, person, 'take-back-consent')).toEqual({
        allowed: false,
        reason: 'insufficient_right',
      });
      expect(await access.authorise(helper, person, 'view')).toEqual(granted);
    } finally {
      await close();
    }
  });
});
