import { asAccountId, asPersonId, type AccessRepository, type Actor } from '@unlisted/core';
import {
  FakeClock,
  FakeJobRepository,
  FakeTimers,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import type { InjectOptions } from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
// The package keeps these to itself: only its own tests need a Postgres without a server.
import { preparePostgres } from '../../../../../packages/db/src/postgres.js';
import {
  APP,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../../../../../packages/db/src/test-support.js';
import { buildApp } from '../../app.js';
import { compose } from '../../compose.js';
import { loadConfig } from '../../config.js';

/** Stands in for a stored value that nobody may see. */
const MARKER = 'mk5f1c';

const ANN = asPersonId('3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b');
const MISSING = '00000000-0000-4000-8000-000000000000';

const accounts = {
  owner: { accountId: asAccountId('account-owner'), role: 'user' },
  helper: { accountId: asAccountId('account-helper'), role: 'user' },
  stranger: { accountId: asAccountId('account-stranger'), role: 'user' },
  admin: { accountId: asAccountId('account-admin'), role: 'admin' },
} as const satisfies Record<string, Actor>;
type Who = keyof typeof accounts;

interface TestDatabase {
  readonly accessRepository: AccessRepository;
  /** Runs SQL that no part of the app would run. */
  readonly damage: (statement: string) => unknown;
  readonly close: () => Promise<void>;
}

const emptyPostgres = sharedPostgres();
const accountIds = Object.values(accounts).map(({ accountId }) => accountId);
const share = { personId: ANN, accountId: accounts.helper.accountId, rights: 'view' } as const;
const permission = {
  personId: ANN,
  accountId: share.accountId,
  permission: 'take-back-consent',
} as const;

/** The owner's person, whom the helper may see and whose consent they may take back. */
const databases: Record<'SQLite' | 'Postgres', () => Promise<TestDatabase>> = {
  SQLite: async () => {
    const { db, schema, accessRepository, close } = await openTestSqlite();
    await db.insert(schema.account).values(seedAccounts(accountIds));
    await db.insert(schema.person).values(seedPerson(ANN, accounts.owner.accountId));
    await db.insert(schema.personAccess).values(share);
    await db.insert(schema.personPermission).values(permission);
    // Otherwise SQLite refuses some of the damage.
    db.run('pragma foreign_keys = off');
    db.run('pragma ignore_check_constraints = on');
    return { accessRepository, damage: (statement) => db.run(statement), close };
  },
  Postgres: async () => {
    const client = await emptyPostgres();
    const { db, schema, accessRepository, close } = await preparePostgres(
      connectPglite(client),
      APP,
    );
    await db.insert(schema.account).values(seedAccounts(accountIds));
    await db.insert(schema.person).values(seedPerson(ANN, accounts.owner.accountId));
    await db.insert(schema.personAccess).values(share);
    await db.insert(schema.personPermission).values(permission);
    // Otherwise Postgres refuses some of the damage.
    await client.exec('set session_replication_role = replica');
    await client.exec('alter table person_access drop constraint person_access_rights_check');
    return { accessRepository, damage: (statement) => client.exec(statement), close };
  },
};

/** The real app on that database, with a route to see a person and one to change them. */
async function setup(name: keyof typeof databases) {
  const { accessRepository, damage, close } = await databases[name]();
  onTestFinished(close);
  const logger = new RecordingLogger();
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-31T00:00:00Z')),
      logger,
      ids: new SequentialIdGenerator(),
      timers: new FakeTimers(),
      jobRepository: new FakeJobRepository(),
      accessRepository,
      actorSource: {
        actorFor: ({ headers }) =>
          Promise.resolve(
            Object.entries(accounts).find(([who]) => who === headers['x-test-account'])?.[1],
          ),
      },
    }),
  );
  const handler = vi.fn(() => ({ ok: true }));
  // A route can say which fields its answers have. That must not make two of them different.
  const message = { type: 'object', properties: { message: { type: 'string' } } };
  app.get(
    '/people/:personId',
    { config: { access: { person: 'view' } }, schema: { response: { '4xx': message } } },
    handler,
  );
  app.post('/people/:personId', { config: { access: { person: 'manage' } } }, handler);

  const lookups = [
    vi.spyOn(accessRepository, 'findOwner'),
    vi.spyOn(accessRepository, 'findGrant'),
  ];
  /** All that somebody gets back, to the byte, and which questions the database was asked. */
  const ask = async (who: Who, personId: string, request: InjectOptions = {}) => {
    for (const lookup of lookups) lookup.mockClear();
    const response = await app.inject({
      ...request,
      url: `/people/${personId}`,
      headers: { ...request.headers, 'x-test-account': who },
    });
    const { statusCode, statusMessage, rawPayload } = response;
    const headers = response.raw.res.getHeaders();
    delete headers.date;
    return {
      answer: { statusCode, statusMessage, headers, body: rawPayload.toString('latin1') },
      asked: lookups.map((lookup) => lookup.mock.calls.length),
    };
  };
  return { ask, damage, logger, handler, close };
}

/** The status for each of them when they want to see the person. */
type Statuses = Readonly<Record<Who, number>>;
const AS_USUAL: Statuses = { owner: 200, helper: 200, stranger: 404, admin: 404 };
const NOBODY: Statuses = { owner: 404, helper: 404, stranger: 404, admin: 404 };

interface Damage {
  readonly what: string;
  readonly statements: readonly string[];
  readonly statuses: Statuses;
  /** For whom there is an entry in the log, and the column that it names. */
  readonly logged?: { readonly column: string; readonly for: readonly Who[] };
}

/** Text that the app cannot tell from a right one, or that it does not know. Both databases take it. */
const IN_BOTH: readonly Damage[] = [
  { what: 'nothing', statements: [], statuses: AS_USUAL },
  {
    what: 'the owner is an account that does not exist',
    statements: [`update person set owner_account_id = '${MARKER}'`],
    statuses: { ...AS_USUAL, owner: 404 },
  },
  {
    what: 'the right is one that the app does not know',
    statements: [`update person_access set rights = '${MARKER}'`],
    statuses: { ...AS_USUAL, helper: 404 },
  },
  {
    what: 'the id is another one',
    statements: [`update person set id = '${MARKER}'`],
    statuses: NOBODY,
  },
  {
    what: 'the share names another account',
    statements: [`update person_access set account_id = '${MARKER}'`],
    statuses: { ...AS_USUAL, helper: 404 },
  },
  {
    what: 'the share names another person',
    statements: [`update person_access set person_id = '${MARKER}'`],
    statuses: { ...AS_USUAL, helper: 404 },
  },
  {
    what: 'the permission is one that the app does not know',
    statements: [`update person_permission set permission = '${MARKER}'`],
    statuses: AS_USUAL,
  },
  {
    what: 'the other addresses are no list',
    statements: [`update person set other_emails = '{"${MARKER}":1}'`],
    statuses: AS_USUAL,
  },
];

const bytes = (table: string, column: string) =>
  `update ${table} set ${column} = cast('${MARKER}' as blob)`;

/** Only SQLite stores bytes in a column for text. */
const IN_SQLITE: readonly Damage[] = [
  {
    what: 'the owner is bytes',
    statements: [bytes('person', 'owner_account_id')],
    // The helper may see the person, so they learn that something is wrong, as before.
    statuses: { ...NOBODY, helper: 500 },
    logged: { column: 'person.owner_account_id', for: ['owner', 'helper', 'stranger', 'admin'] },
  },
  {
    what: 'the right is bytes',
    statements: [bytes('person_access', 'rights')],
    statuses: { ...AS_USUAL, helper: 404 },
    logged: { column: 'person_access.rights', for: ['helper'] },
  },
  {
    what: 'the owner and the right are bytes',
    statements: [bytes('person', 'owner_account_id'), bytes('person_access', 'rights')],
    statuses: NOBODY,
    logged: { column: 'person.owner_account_id', for: ['owner', 'helper', 'stranger', 'admin'] },
  },
  { what: 'the id is bytes', statements: [bytes('person', 'id')], statuses: NOBODY },
  {
    what: 'the share has bytes for the account',
    statements: [bytes('person_access', 'account_id')],
    statuses: { ...AS_USUAL, helper: 404 },
  },
  {
    what: 'the share has bytes for the person',
    statements: [bytes('person_access', 'person_id')],
    statuses: { ...AS_USUAL, helper: 404 },
  },
  {
    what: 'the permission is bytes',
    statements: [bytes('person_permission', 'permission')],
    statuses: AS_USUAL,
  },
  { what: 'the name is bytes', statements: [bytes('person', 'display_name')], statuses: AS_USUAL },
];

const CASES = [
  ...(['SQLite', 'Postgres'] as const).flatMap((name) => IN_BOTH.map((one) => ({ name, ...one }))),
  ...IN_SQLITE.map((one) => ({ name: 'SQLite' as const, ...one })),
];

const everybody = Object.keys(accounts) as Who[];

describe('[isolation-rule-2] a person whose stored data is damaged', () => {
  it.each(CASES)('$name: $what', async ({ name, statements, statuses, logged }) => {
    const { ask, damage, logger, handler } = await setup(name);
    const missing = await ask('stranger', MISSING);
    expect(missing.answer.statusCode).toBe(404);
    for (const statement of statements) await damage(statement);

    for (const who of everybody) {
      logger.entries.length = 0;
      handler.mockClear();
      const { answer, asked } = await ask(who, ANN);
      expect([who, answer.statusCode]).toEqual([who, statuses[who]]);
      if (answer.statusCode === 404) expect(answer).toEqual(missing.answer);
      expect(asked).toEqual(missing.asked);
      expect(handler).toHaveBeenCalledTimes(answer.statusCode === 200 ? 1 : 0);

      const isLogged = logged?.for.includes(who) === true;
      expect(logger.entries).toHaveLength(isLogged ? 1 : 0);
      if (isLogged) {
        expect(logger.entries[0]).toMatchObject({
          level: 'error',
          fields: {
            method: 'GET',
            route: '/people/:personId',
            code: 'UNREADABLE_VALUE',
            column: logged.column,
            problemCode: 'APP-01',
          },
        });
      }
      for (const secret of [MARKER, ANN, ...accountIds]) {
        expect(logger.contains(secret)).toBe(false);
        expect(JSON.stringify(answer)).not.toContain(secret);
      }
    }
  });

  it('is not found for a stranger with any kind of request, and the log says why', async () => {
    const { ask, damage, logger, handler } = await setup('SQLite');
    const requests: InjectOptions[] = [
      { method: 'HEAD' },
      { method: 'GET', query: { undeclared: 'x' } },
      { method: 'POST' },
      { method: 'POST', headers: { 'content-type': 'application/json' }, payload: '{ not json' },
    ];
    await damage(bytes('person', 'owner_account_id'));
    for (const request of requests) {
      logger.entries.length = 0;
      const missing = await ask('stranger', MISSING, request);
      expect(missing.answer.statusCode).toBe(404);
      expect(logger.entries).toEqual([]);
      expect(await ask('stranger', ANN, request)).toEqual(missing);
      expect(logger.entries).toEqual([
        {
          level: 'error',
          message:
            'Nobody can tell whether an account may see a person, because what is stored about that ' +
            'is damaged. The answer was "not found"',
          fields: {
            method: request.method,
            route: '/people/:personId',
            error: 'UnreadableAccessError',
            code: 'UNREADABLE_VALUE',
            column: 'person.owner_account_id',
            problemCode: 'APP-01',
          },
        },
      ]);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('is not found for a stranger also when the entry in the log fails', async () => {
    const { ask, damage, logger } = await setup('SQLite');
    const missing = await ask('stranger', MISSING);
    await damage(bytes('person', 'owner_account_id'));
    vi.spyOn(logger, 'error').mockImplementation(() => {
      throw new Error(MARKER);
    });
    expect(await ask('stranger', ANN)).toEqual(missing);
  });

  it('stays an error for the owner when a share of their own with them is damaged', async () => {
    const { ask, damage, logger } = await setup('SQLite');
    await damage(`update person_access set account_id = '${accounts.owner.accountId}'`);
    expect((await ask('owner', ANN)).answer.statusCode).toBe(200);
    await damage(bytes('person_access', 'rights'));
    expect((await ask('owner', ANN)).answer.statusCode).toBe(500);
    expect(logger.entries).toMatchObject([
      {
        message: 'Access check failed, request refused',
        fields: { code: 'UNREADABLE_VALUE', column: 'person_access.rights' },
      },
    ]);
  });

  it('stays an error for everybody when the database does not answer', async () => {
    const { ask, damage, close } = await setup('SQLite');
    await damage(bytes('person', 'owner_account_id'));
    await close();
    const expected = await ask('stranger', MISSING);
    expect(expected.answer.statusCode).toBe(500);
    for (const who of everybody) expect(await ask(who, ANN)).toEqual(expected);
  });
});
