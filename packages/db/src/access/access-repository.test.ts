import { FakeAccessRepository } from '@unlisted/testing';
import { openTestPostgres, openTestSqlite, seedAccounts, seedPerson } from '../test-support.js';
import {
  CONTRACT_ACCOUNTS,
  describeAccessRepositoryContract,
  type AccessRepositoryHarness,
} from './access-repository-contract.js';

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
    close,
  };
});

describeAccessRepositoryContract('Postgres', async (): Promise<AccessRepositoryHarness> => {
  const { db, schema, accessRepository, close } = await openTestPostgres();
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  return {
    repository: accessRepository,
    addPerson: async (personId, owner) => {
      await db.insert(schema.person).values(seedPerson(personId, owner));
    },
    grant: async (personId, accountId, rights) => {
      await db.insert(schema.personAccess).values({ personId, accountId, rights });
    },
    close,
  };
});
