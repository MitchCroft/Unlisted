import { asAccountId, asPersonId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  START,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';

const emptyPostgres = sharedPostgres();
const openTestPostgres = async (): Promise<Awaited<ReturnType<typeof preparePostgres>>> =>
  preparePostgres(connectPglite(await emptyPostgres()), APP);

const alice = asAccountId('account-alice');
const first = asPersonId('person-1');
const second = asPersonId('person-2');

describe.each([
  ['SQLite', openTestSqlite],
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  ['Postgres', openTestPostgres as unknown as typeof openTestSqlite],
])('[isolation-rule-4] %s, whatever the code does', (_name, open) => {
  async function seeded(): ReturnType<typeof openTestSqlite> {
    const database = await open();
    const { db, schema } = database;
    await db.insert(schema.account).values(seedAccounts([alice]));
    await db.insert(schema.person).values([seedPerson(first, alice), seedPerson(second, alice)]);
    return database;
  }
  const row = (id: string, personId: typeof first, state: string) => ({
    id,
    personId,
    kind: 'prepare' as const,
    state: state as 'running',
    createdAt: START,
  });

  it('holds only one running job for a person', async () => {
    const { db, schema, close } = await seeded();
    await db.insert(schema.job).values(row('job-1', first, 'running'));
    await expect(
      (async () => {
        await db.insert(schema.job).values(row('job-2', first, 'running'));
      })(),
    ).rejects.toMatchObject({ table: 'job' });
    expect(await db.select().from(schema.job)).toMatchObject([{ id: 'job-1' }]);
    await close();
  });

  it('cannot turn a waiting job into a second running one', async () => {
    const { db, schema, close } = await seeded();
    await db
      .insert(schema.job)
      .values([row('job-1', first, 'running'), row('job-2', first, 'queued')]);
    await expect(
      (async () => {
        await db.update(schema.job).set({ state: 'running' });
      })(),
    ).rejects.toMatchObject({ table: 'job' });
    await close();
  });

  it('holds a running job for each of two people, and any number of others', async () => {
    const { db, schema, close } = await seeded();
    const others = ['queued', 'done', 'failed'].flatMap((state) => [
      row(`${state}-1`, first, state),
      row(`${state}-2`, first, state),
    ]);
    await db
      .insert(schema.job)
      .values([row('job-1', first, 'running'), row('job-2', second, 'running'), ...others]);
    expect(await db.select().from(schema.job)).toHaveLength(8);
    await close();
  });
});
