import { createServer, type AddressInfo, type Socket } from 'node:net';
import { inspect } from 'node:util';
import { RecordingLogger } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PostgresQueryError, keepValuesOutOfErrors } from './postgres-errors.js';
import { connectPostgres, preparePostgres, type PostgresConnection } from './postgres.js';
import { APP } from './test-support.js';

const LIMIT_MS = 300;
const SET = `SET default_transaction_isolation = 'read committed'`;

/** One message of the Postgres protocol. */
function message(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

const READY = message('Z', Buffer.from('I'));
const LOGGED_IN = Buffer.concat([message('R', Buffer.alloc(4)), READY]);
const DONE = Buffer.concat([message('C', Buffer.from('SELECT 0\0')), READY]);
const refusal = (severity: string, code: string): Buffer =>
  message('E', Buffer.from(`S${severity}\0V${severity}\0C${code}\0Mmade-up words\0\0`));

/** What the level does needs a real server: see `postgres-server.test.ts`. */
describe('[database-version] a server or a pooler that is asked for the isolation level', () => {
  const sockets = new Set<Socket>();
  /** What the app sent to log in, for each connection. */
  let logins: string[] = [];
  /** What was sent on each connection after that, in order. */
  let sent: string[][] = [];
  let answerToSet = (socket: Socket): void => void socket.write(DONE);
  const server = createServer((socket) => {
    const own: string[] = [];
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.once('data', (login) => {
      logins.push(login.toString('latin1'));
      sent.push(own);
      socket.write(LOGGED_IN);
      socket.on('data', (data) => {
        // A query without values, or one with values, which has an empty name in front of it.
        const query = /^(?:Q.{4}|P.{4}\0)([^\0]*)\0/s.exec(data.toString('latin1'))?.[1];
        if (query === undefined) return;
        own.push(query);
        if (query === SET) answerToSet(socket);
        else socket.write(DONE);
      });
    });
  });
  let logger = new RecordingLogger();
  let url = '';

  beforeEach(async () => {
    logins = [];
    sent = [];
    answerToSet = (socket) => void socket.write(DONE);
    logger = new RecordingLogger();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    url = `postgres://made-up-user:made-up-password@127.0.0.1:${String(port)}/made-up-name`;
  });

  afterEach(async () => {
    const stopped = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    await stopped;
  });

  /** Also checks that nothing was thrown outside a promise, which would stop the app. */
  async function withConnection(run: (one: PostgresConnection) => Promise<void>): Promise<void> {
    const crashes: unknown[] = [];
    const recordCrash = (error: unknown): void => void crashes.push(error);
    process.on('uncaughtExceptionMonitor', recordCrash);
    const connection = connectPostgres(url, logger, LIMIT_MS);
    try {
      await run(connection);
    } finally {
      await connection.close();
      process.off('uncaughtExceptionMonitor', recordCrash);
    }
    expect(crashes).toEqual([]);
    expect(inspect(logger.entries, { depth: null })).not.toMatch(/made-up|127\.0\.0\.1/);
  }

  async function failureOf(work: PromiseLike<unknown>): Promise<Error> {
    const error: unknown = await Promise.resolve(work).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof Error)) throw new Error('expected a failure');
    return error;
  }

  it('asks once on each connection, before anything else', async () => {
    await withConnection(async ({ db, exclusively }) => {
      await db.execute('first');
      await db.execute('second');
      await exclusively(({ db: session }) => session.execute('third'));
      await db.transaction((transaction) => transaction.execute('fourth'));
    });
    // Not as an option of the login, because PgBouncer refuses the whole connection then.
    for (const login of logins) expect(login).not.toMatch(/options|isolation/);
    expect(sent.map(([first]) => first)).toEqual([SET, SET]);
    expect(sent.flat().filter((query) => query === SET)).toHaveLength(2);
    expect(sent[0]?.slice(1, 3)).toEqual(['first', 'second']);
    expect(logger.entries).toEqual([]);
  });

  it('goes on with the level of the server when it refuses, and says so once', async () => {
    answerToSet = (socket) => void socket.write(Buffer.concat([refusal('ERROR', '0A000'), READY]));
    await withConnection(async ({ db, exclusively }) => {
      await Promise.all([db.execute('first'), db.execute('second')]);
      await exclusively(({ db: session }) => session.execute('third'));
    });
    expect(sent).toHaveLength(2);
    expect(sent.flat().filter((query) => query !== SET)).toEqual(
      expect.arrayContaining(['first', 'second', 'third']),
    );
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('default_transaction_isolation') as string,
        fields: { problemCode: 'DATABASE-01', code: '0A000' },
      },
    ]);
  });

  it('gives up a connection on which it gets no answer, so that no work is sent on it', async () => {
    answerToSet = () => undefined;
    await withConnection(async (connection) => {
      const { db } = connection;
      const start = await failureOf(preparePostgres(connection, APP));
      expect(start.message).toBe('no connection to Postgres within 0.3 seconds');

      keepValuesOutOfErrors(db);
      const work = [
        db.execute('first'),
        db.transaction((transaction) => transaction.execute('first')),
      ];
      for (const error of await Promise.all(work.map(failureOf))) {
        expect(error).toBeInstanceOf(PostgresQueryError);
        expect(error).toMatchObject({ outcomeUnknown: false });
        expect(error.message).toContain('failed (no connection to Postgres within 0.3 seconds)');
      }
      await expect.poll(() => sockets.size).toBe(0);
      expect(sent).toEqual([[SET], [SET], [SET]]);

      answerToSet = (socket) => void socket.write(DONE);
      await db.execute('second');
      expect(sent[3]).toEqual([SET, 'second']);
    });
  });

  it.each([
    // What PgBouncer says when it cannot get to the server behind it.
    ['is ended by a pooler', '08P01', (one: Socket) => one.end(refusal('FATAL', '08P01'))],
    ['is ended for a restart', '57P01', (one: Socket) => one.end(refusal('FATAL', '57P01'))],
    ['is lost', undefined, (one: Socket) => one.destroy()],
  ])('sends no work on a connection that %s, and makes a new one', async (_case, code, lose) => {
    answerToSet = lose;
    await withConnection(async ({ db }) => {
      keepValuesOutOfErrors(db);
      const error = await failureOf(db.execute('first'));
      expect(error).toBeInstanceOf(PostgresQueryError);
      expect(error).toMatchObject({ code });
      expect(sent).toEqual([[SET]]);
      answerToSet = (socket) => void socket.write(DONE);
      await db.execute('second');
      expect(sent).toEqual([[SET], [SET, 'second']]);
    });
    // With a code, the failed work says enough.
    const loss = { level: 'warn', message: 'Lost a Postgres connection', fields: {} };
    expect(logger.entries).toEqual(code === undefined ? [loss] : []);
  });
});
