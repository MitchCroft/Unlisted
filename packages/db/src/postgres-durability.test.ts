import type { PGlite } from '@electric-sql/pglite';
import { RecordingLogger, type LogEntry } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { preparePostgres } from './postgres.js';
import { APP, connectPglite, sharedPostgres } from './test-support.js';

const emptyPostgres = sharedPostgres();

async function logOfAStart(client: PGlite): Promise<readonly LogEntry[]> {
  const logger = new RecordingLogger();
  const options = { ...APP, logger, settingLimitMs: 50 };
  await expect(preparePostgres(connectPglite(client), options)).resolves.toMatchObject({
    dialect: 'postgres',
  });
  // Every warning here is about the same problem, with the same way to fix it.
  for (const { fields } of logger.entries) {
    expect(fields).toHaveProperty('problemCode', 'DATABASE-03');
  }
  return logger.entries;
}

/** The same Postgres, except that it answers the question for the settings in this way. */
const answering = (
  client: PGlite,
  answer: (ask: () => Promise<{ rows: unknown[][] }>) => Promise<unknown>,
): PGlite =>
  new Proxy(client, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== 'function') return value;
      return (...values: unknown[]): unknown =>
        property === 'query' && String(values[0]).includes('synchronous_commit')
          ? answer(() => Reflect.apply(value, target, values) as Promise<{ rows: unknown[][] }>)
          : Reflect.apply(value, target, values);
    },
  });

const NAMES = ['synchronous_commit', 'fsync', 'full_page_writes'];

/** What Postgres answers when only these are off, each set at the place that Postgres names. */
const withOff = (off: Readonly<Record<string, string>>): { rows: unknown[][]; fields: [] } => ({
  rows: NAMES.map((name) => [name, name in off ? 'off' : 'on', off[name] ?? 'default']),
  fields: [],
});

/** The in-process Postgres has `fsync` off, and it cannot be changed there. */
const withFsync = (client: PGlite): PGlite =>
  answering(client, async (ask) => {
    const answer = await ask();
    const rows = answer.rows.map((row) => (row[0] === 'fsync' ? ['fsync', 'on', 'default'] : row));
    return { ...answer, rows };
  });

describe('[postgres-durability] [error-codes] a start on Postgres', () => {
  it('warns once, with what can happen and what helps, when Postgres may lose its last changes', async () => {
    const client = await emptyPostgres();
    await client.exec('SET synchronous_commit = off');
    const entries = await logOfAStart(withFsync(client));
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe('warn');
    expect(entries[0]?.message).not.toMatch(/fsync|full_page_writes|damage/);
    expect(entries[0]?.message).toContain('synchronous_commit is off');
    expect(entries[0]?.message).toContain('can run a second time');
    expect(entries[0]?.message).toContain('Set it to on');
    // Postgres does not look at its configuration file again by itself.
    expect(entries[0]?.message).toContain('for the whole server');
    expect(entries[0]?.message).toContain('read its settings again');
  });

  it('names all that are off in the one warning, also when Postgres can damage the database', async () => {
    const client = await emptyPostgres();
    await client.exec('SET synchronous_commit = off');
    const entries = await logOfAStart(client);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe('warn');
    expect(entries[0]?.message).toContain('synchronous_commit and fsync are off for the whole');
    expect(entries[0]?.message).toContain('damage the whole database');
    expect(entries[0]?.message).toContain('Set them to on there');
  });

  it.each(['fsync', 'full_page_writes'])('warns when only %s is off', async (name) => {
    const client = answering(await emptyPostgres(), () =>
      Promise.resolve(withOff({ [name]: 'configuration file' })),
    );
    const entries = await logOfAStart(client);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe('warn');
    expect(entries[0]?.message).toContain(`because ${name} is off for the whole server.`);
    expect(entries[0]?.message).toContain('damage the whole database');
    expect(entries[0]?.message).toContain('Set it to on there, let Postgres read its settings');
    // It can be off on purpose, and then the operator should not or cannot change it.
    expect(entries[0]?.message).toContain('Some providers');
    expect(entries[0]?.message).toContain('ZFS needs fsync, but not full_page_writes');
    expect(entries[0]?.message).toContain('Leave off only what yours does not need');
  });

  it('says for each setting where it is off', async () => {
    const client = answering(await emptyPostgres(), () =>
      Promise.resolve(
        withOff({ synchronous_commit: 'user', fsync: 'default', full_page_writes: 'command line' }),
      ),
    );
    const entries = await logOfAStart(client);
    expect(entries.map(({ message }) => message)).toEqual([
      expect.stringContaining(
        'because synchronous_commit is off for the database user, and fsync and ' +
          'full_page_writes are off for the whole server.',
      ),
    ]);
  });

  // Really setting it would change every test that shares the server.
  it('names the setting for all users, which counts before the one of the server', async () => {
    const client = answering(await emptyPostgres(), () =>
      Promise.resolve(withOff({ synchronous_commit: 'global' })),
    );
    const entries = await logOfAStart(client);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.message).toContain('is off for all database users (ALTER ROLE ALL).');
    expect(entries[0]?.message).toContain('Set it to on there, and start the app again');
    expect(entries[0]?.message).not.toContain('read its settings again');
  });

  it.each(['fails', 'comes'])(
    'gives up when there is no answer, and says nothing more when one %s later',
    async (end) => {
      let answerLate = (): void => undefined;
      const late = new Promise((resolve, reject) => {
        answerLate = () => {
          if (end === 'comes') resolve(withOff({ synchronous_commit: 'user' }));
          else reject(new Error('marker-5f1c'));
        };
      });
      const client = answering(await emptyPostgres(), () => late);
      const entries = await logOfAStart(client);
      const expected = {
        level: 'warn',
        message: expect.stringContaining('could not be read') as string,
        fields: { problemCode: 'DATABASE-03', error: 'no answer in time', limitMs: 50 },
      };
      expect(entries).toEqual([expected]);
      answerLate();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(entries).toEqual([expected]);
    },
  );

  it.each(['on', 'local', 'remote_write', 'remote_apply'])(
    'does not warn when the setting is %s',
    async (value) => {
      const client = await emptyPostgres();
      await client.exec(`SET synchronous_commit = ${value}`);
      expect(await logOfAStart(withFsync(client))).toEqual([]);
    },
  );

  it('says that the setting could not be read, without the text of the error', async () => {
    const failure = Object.assign(new Error('marker-5f1c one@example.org'), {
      code: '42501',
      severity: 'ERROR',
      detail: 'marker-5f1c',
    });
    const client = answering(await emptyPostgres(), () => Promise.reject(failure));
    const entries = await logOfAStart(client);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'warn',
      fields: { error: 'PostgresQueryError', code: '42501' },
    });
    expect(entries[0]?.message).toContain('could not be read');
    expect(entries[0]?.message).toContain('synchronous_commit, fsync and full_page_writes');
    expect(JSON.stringify(entries)).not.toMatch(/marker|example/);
  });

  it.each(NAMES)('says so as well when Postgres does not know %s', async (unknown) => {
    const { rows, fields } = withOff({});
    const client = answering(await emptyPostgres(), () =>
      Promise.resolve({ rows: rows.filter(([name]) => name !== unknown), fields }),
    );
    const entries = await logOfAStart(client);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.message).toContain('could not be read');
    expect(entries[0]?.fields).toEqual({ problemCode: 'DATABASE-03' });
  });
});
