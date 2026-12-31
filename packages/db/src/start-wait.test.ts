import type { PGlite } from '@electric-sql/pglite';
import { FakeTimers, RecordingLogger } from '@unlisted/testing';
import { cp } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import {
  preparePostgres,
  type PostgresConnection,
  type PostgresPrepareOptions,
} from './postgres.js';
import {
  APP,
  addMigration,
  connectPglite,
  sharedPostgres,
  withTempFolder,
} from './test-support.js';

const emptyPostgres = sharedPostgres();

const LIMIT_MS = 30_000;
const LONG = 24 * 3_600_000;

/** Something that a start waits for until the test lets it go on. */
function gate(): {
  readonly reached: Promise<void>;
  readonly wait: () => Promise<void>;
  open(): void;
} {
  let open = (): void => undefined;
  let reach = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (reach = resolve));
  return {
    reached,
    wait: () => {
      reach();
      return opened;
    },
    open: () => {
      open();
    },
  };
}

/** The same Postgres, except that a method waits at the gate when its first value holds this text. */
const holding = (
  client: PGlite,
  method: 'query' | 'transaction',
  text: string,
  wait: () => Promise<void>,
): PGlite =>
  new Proxy(client, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== 'function') return value;
      return (...values: unknown[]): unknown => {
        const ask = (): unknown => Reflect.apply(value, target, values);
        return property === method && String(values[0]).includes(text) ? wait().then(ask) : ask();
      };
    },
  });

/** The in-process Postgres has `fsync` off, which is another warning. */
const withoutOthers = (logger: RecordingLogger): readonly unknown[] =>
  logger.entries.filter(({ fields }) => fields['problemCode'] !== 'DATABASE-03');

const entry = (waitsFor: string): object => ({
  level: 'warn',
  message: expect.stringMatching(
    new RegExp(`^The start .*30 seconds.* It waits for ${waitsFor}.*START-24$`),
  ) as unknown,
  fields: { problemCode: 'START-24' },
});

/** Starts, waits at the gate for a day, and then goes on. */
async function startThatWaits(
  connection: PostgresConnection,
  { reached, open }: Pick<ReturnType<typeof gate>, 'reached' | 'open'>,
  waitsFor: string,
  more: Partial<PostgresPrepareOptions> = {},
): Promise<void> {
  const timers = new FakeTimers();
  const logger = new RecordingLogger();
  const starting = preparePostgres(connection, { ...APP, ...more, timers, logger });
  await reached;
  await timers.advance(LIMIT_MS - 1);
  expect(withoutOthers(logger)).toEqual([]);
  await timers.advance(1);
  expect(withoutOthers(logger)).toEqual([entry(waitsFor)]);
  await timers.advance(LONG);
  open();
  await expect(starting).resolves.toMatchObject({ dialect: 'postgres' });
  expect(withoutOthers(logger)).toEqual([entry(waitsFor)]);
  expect(timers.count).toBe(0);
}

describe('[logging] [error-codes] a start on Postgres that waits', () => {
  it('says once that no answer comes to the questions about the connection', async () => {
    const connection = connectPglite(await emptyPostgres());
    const answer = gate();
    const checkSessions: PostgresConnection['checkSessions'] = (signedIn) => {
      signedIn();
      return answer.wait();
    };
    await startThatWaits({ ...connection, checkSessions }, answer, 'an answer of Postgres');
  });

  it('says that another start may not have finished', async () => {
    const connection = connectPglite(await emptyPostgres());
    const turn = gate();
    const exclusively: PostgresConnection['exclusively'] = async (work) => {
      await turn.wait();
      return connection.exclusively(work);
    };
    await startThatWaits({ ...connection, exclusively }, turn, 'its turn');
  });

  it('says that no answer comes to a question about what is in the database', async () => {
    const answer = gate();
    const client = holding(await emptyPostgres(), 'query', 'to_regclass', answer.wait);
    await startThatWaits(connectPglite(client), answer, 'an answer of Postgres');
  });

  it.each(['the upgrade', 'the backup before it'])('says that %s takes long', async (what) => {
    await withTempFolder(async (migrationsFolder) => {
      const client = await emptyPostgres();
      await preparePostgres(connectPglite(client), APP);
      await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
      await addMigration(migrationsFolder, '9999_long', ['SELECT 4711']);
      const end = gate();
      const isBackup = what !== 'the upgrade';
      const using = isBackup ? client : holding(client, 'transaction', '', end.wait);
      const backup = (): Promise<void> => (isBackup ? end.wait() : Promise.resolve());
      const connection = connectPglite(using);
      await startThatWaits(connection, end, 'the upgrade', { migrationsFolder, backup });
    });
  });

  it('counts from the sign-in, because the wait for a connection has a limit of its own', async () => {
    const connection = connectPglite(await emptyPostgres());
    const timers = new FakeTimers();
    const logger = new RecordingLogger();
    const signIn = gate();
    const answer = gate();
    const starting = preparePostgres(
      {
        ...connection,
        checkSessions: async (signedIn) => {
          await signIn.wait();
          signedIn();
          await answer.wait();
        },
      },
      { ...APP, timers, logger },
    );
    await timers.advance(LONG);
    expect(logger.entries).toEqual([]);
    signIn.open();
    await answer.reached;
    await timers.advance(LIMIT_MS - 1);
    expect(logger.entries).toEqual([]);
    await timers.advance(1);
    expect(logger.entries).toEqual([entry('an answer of Postgres')]);
    answer.open();
    await starting;
  });

  it('says nothing when all is quick or fails, also not later', async () => {
    const connection = connectPglite(await emptyPostgres());
    const timers = new FakeTimers();
    const logger = new RecordingLogger();
    const options = { ...APP, timers, logger };
    await preparePostgres(connection, options);
    expect(timers.count).toBe(0);
    const failing: PostgresConnection = {
      ...connection,
      exclusively: () => Promise.reject(new Error('made-up')),
    };
    await expect(preparePostgres(failing, options)).rejects.toThrow('made-up');
    expect(timers.count).toBe(0);
    await timers.advance(LONG);
    expect(withoutOthers(logger)).toEqual([]);
  });
});
