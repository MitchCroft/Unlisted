import { inspect } from 'node:util';
import { asPersonId, type AccountId } from '@unlisted/core';
import { FakeCredentialRepository } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { AppDatabase } from '../open-database.js';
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
  CONTRACT_PEOPLE,
  describeCredentialRepositoryContract,
  type CredentialRepositoryHarness,
} from './credential-repository-contract.js';
import { credentialRepositoryFor } from './index.js';

const emptyPostgres = sharedPostgres();

describeCredentialRepositoryContract('FakeCredentialRepository', () => {
  const repository = new FakeCredentialRepository();
  return Promise.resolve({
    repository,
    addChannel: (accountId, channelId) => {
      repository.addChannel(accountId, channelId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  });
});

const channel = (accountId: AccountId, id: string) => ({
  id,
  accountId,
  kind: 'ntfy',
  settings: {},
  enabled: true,
  eventFilters: [],
});

async function sqliteHarness(): Promise<CredentialRepositoryHarness> {
  const database = await openTestSqlite();
  const { db, schema, close } = database;
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  await db
    .insert(schema.person)
    .values(CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner)));
  return {
    repository: credentialRepositoryFor(database),
    addChannel: async (accountId, id) => {
      await db.insert(schema.notificationChannel).values(channel(accountId, id));
    },
    close,
  };
}

async function postgresHarness(): Promise<CredentialRepositoryHarness> {
  const database = await preparePostgres(connectPglite(await emptyPostgres()), APP);
  const { db, schema, close } = database;
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  await db
    .insert(schema.person)
    .values(CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner)));
  return {
    repository: credentialRepositoryFor(database),
    addChannel: async (accountId, id) => {
      await db.insert(schema.notificationChannel).values(channel(accountId, id));
    },
    close,
  };
}

describeCredentialRepositoryContract('SQLite', sqliteHarness);
describeCredentialRepositoryContract('Postgres', postgresHarness);

describe('[encryption-at-rest] a credential that cannot be stored', () => {
  it.each<[AppDatabase['dialect'], () => Promise<CredentialRepositoryHarness>]>([
    ['sqlite', sqliteHarness],
    ['postgres', postgresHarness],
  ])('leaves its sealed value and settings out of the error: %s', async (_dialect, create) => {
    const harness = await create();
    try {
      const error: unknown = await harness.repository
        .saveMailConnection({
          id: 'mailbox-1',
          personId: asPersonId('nobody'),
          kind: 'smtp',
          preset: undefined,
          settings: { user: 'marker-login@example.org' },
          lastTest: undefined,
          sealedSecret: 'marker-sealed',
        })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(inspect(error, { depth: null, showHidden: true })).not.toContain('marker-');
    } finally {
      await harness.close();
    }
  });
});
