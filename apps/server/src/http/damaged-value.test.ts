import { asAccountId, asPersonId } from '@unlisted/core';
import { openDatabase } from '@unlisted/db';
import {
  FakeClock,
  FakeTimers,
  FakeJobRepository,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';

/** Stands in for personal data. SQLite stores any text in any column. */
const MARKER = 'mk5f1c';
const START = new Date('2026-12-30T00:00:00Z');

const owner = asAccountId('account-owner');
const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');

/** The real app on a real database, with one route for everybody and one about a person. */
async function setup() {
  const [clock, logger] = [new FakeClock(START), new RecordingLogger()];
  const database = await openDatabase({
    url: 'sqlite::memory:',
    clock,
    timers: new FakeTimers(),
    appVersion: '0.0.0-test',
    logger,
  });
  if (database.dialect !== 'sqlite') throw new Error('Expected SQLite');
  onTestFinished(() => database.close());
  const { db, schema } = database;
  await db.insert(schema.account).values({
    id: owner,
    displayName: MARKER,
    email: 'owner@example.org',
    role: 'user',
    status: 'active',
    createdAt: START,
    updatedAt: START,
  });
  await db.insert(schema.person).values({
    id: ann,
    ownerAccountId: owner,
    displayName: MARKER,
    reviewMode: 'every_batch',
    status: 'active',
  });
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const app = buildApp(
    compose(config, {
      clock,
      logger,
      ids: new SequentialIdGenerator(),
      timers: new FakeTimers(),
      jobRepository: new FakeJobRepository(),
      accessRepository: database.accessRepository,
      actorSource: { actorFor: () => Promise.resolve({ accountId: owner, role: 'user' }) },
    }),
  );
  app.get('/people/:personId', { config: { access: { person: 'view' } } }, () => 'x');
  app.get('/accounts', { config: { access: 'public' } }, async () => {
    return (await db.select().from(schema.account)).length;
  });
  return { app, db, logger };
}

describe('[logging] a damaged value that a request reads', () => {
  it('is in the log once, with its table and column, and never the value', async () => {
    const { app, db, logger } = await setup();
    db.run(`update account set created_at = '${MARKER}'`);
    const response = await app.inject('/accounts');
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('created_at');
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'A request failed',
        fields: {
          method: 'GET',
          route: '/accounts',
          error: 'SqliteQueryError',
          code: 'UNREADABLE_VALUE',
          column: 'account.created_at',
          problemCode: 'APP-01',
        },
      },
    ]);
    expect(logger.contains(MARKER)).toBe(false);
  });

  it('is named also when it is the owner of a person, whom the access check asks for', async () => {
    const { app, db, logger } = await setup();
    expect((await app.inject(`/people/${ann}`)).statusCode).toBe(200);
    db.run('pragma foreign_keys = off');
    db.run(`update person set owner_account_id = cast('${MARKER}' as blob)`);
    // Nobody can recognise the owner now, so it is as for a stranger: see access/damaged-person.test.ts.
    expect((await app.inject(`/people/${ann}`)).statusCode).toBe(404);
    expect(logger.entries).toMatchObject([
      {
        level: 'error',
        fields: { code: 'UNREADABLE_VALUE', column: 'person.owner_account_id' },
      },
    ]);
  });
});
