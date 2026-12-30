import { createServer, type AddressInfo, type Socket } from 'node:net';
import { inspect } from 'node:util';
import { RecordingLogger } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgresQueryError, keepValuesOutOfErrors } from './postgres-errors.js';
import { clientWithOwnLevel } from './postgres-isolation.js';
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
  let answerToLogin = (socket: Socket): void => void socket.write(LOGGED_IN);
  let answerToSet = (socket: Socket): void => void socket.write(DONE);
  const server = createServer((socket) => {
    const own: string[] = [];
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.once('data', (login) => {
      logins.push(login.toString('latin1'));
      sent.push(own);
      answerToLogin(socket);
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
    answerToLogin = (socket) => void socket.write(LOGGED_IN);
    answerToSet = (socket) => void socket.write(DONE);
    logger = new RecordingLogger();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    url = `postgres://made-up-user:made-up-password@127.0.0.1:${String(port)}/made-up-name`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    const stopped = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    await stopped;
  });

  /** Also checks that nothing was thrown outside a promise, which would stop the app. */
  async function withConnection(
    run: (one: PostgresConnection) => Promise<void>,
    limitMs = LIMIT_MS,
  ): Promise<void> {
    const crashes: unknown[] = [];
    const recordCrash = (error: unknown): void => void crashes.push(error);
    process.on('uncaughtExceptionMonitor', recordCrash);
    const connection = connectPostgres(url, logger, limitMs);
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

  it('has the level too when somebody connects without the pool', async () => {
    const client = new (clientWithOwnLevel(logger))(url);
    expect(await client.connect()).toBe(client);
    expect(sent).toEqual([[SET]]);
    await client.end();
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

  it('gives up after 30 seconds in all when the login is slow too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let login: Socket | undefined;
    answerToLogin = (socket) => {
      login = socket;
    };
    answerToSet = () => undefined;
    const connection = connectPostgres(url, logger);
    let isOver = false;
    const failure = failureOf(connection.db.execute('first')).finally(() => {
      isOver = true;
    });
    await vi.waitUntil(() => login !== undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    login?.write(LOGGED_IN);
    await vi.waitUntil(() => sent.flat().length > 0);
    // Waiting for the login and the question has moved the clock a little too.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitUntil(() => isOver, { timeout: 500 });
    expect(inspect(await failure)).toContain('no connection to Postgres within 30 seconds');
    expect(sent).toEqual([[SET]]);
    await connection.close();
  });

  it.each([
    // What PgBouncer says when it cannot get to the server behind it.
    ['is ended by a pooler', '08P01', (one: Socket) => one.end(refusal('FATAL', '08P01'))],
    ['is ended for a restart', '57P01', (one: Socket) => one.end(refusal('FATAL', '57P01'))],
    ['is ended for another reason', '53300', (one: Socket) => one.end(refusal('FATAL', '53300'))],
    ['is lost', undefined, (one: Socket) => one.destroy()],
  ])('sends no work on a connection that %s, and makes a new one', async (_case, code, lose) => {
    answerToSet = lose;
    await withConnection(async ({ db }) => {
      keepValuesOutOfErrors(db);
      const error = await failureOf(db.execute('first'));
      expect(error).toBeInstanceOf(PostgresQueryError);
      expect(error).toMatchObject({ code, outcomeUnknown: false });
      expect(sent).toEqual([[SET]]);
      answerToSet = (socket) => void socket.write(DONE);
      await db.execute('second');
      expect(sent).toEqual([[SET], [SET, 'second']]);
    });
  });

  // The pool forgets a connection that was not made, so nothing else would ever close it.
  it.each<[string, () => void]>([
    [
      'the login',
      () => {
        answerToLogin = (socket) => void socket.write(refusal('FATAL', '28P01'));
      },
    ],
    [
      'the question for the level with FATAL',
      () => {
        answerToSet = (socket) => void socket.write(refusal('FATAL', '53300'));
      },
    ],
    [
      'the question for the level because it is stopping',
      () => {
        answerToSet = (socket) =>
          void socket.write(Buffer.concat([refusal('ERROR', '57P01'), READY]));
      },
    ],
  ])(
    'closes a connection when the other side refuses %s and leaves it open',
    async (_what, set) => {
      set();
      await withConnection(async (connection) => {
        const { db } = connection;
        keepValuesOutOfErrors(db);
        const work = [
          ...['first', 'second', 'third'].map((query) => db.execute(query)),
          db.transaction((own) => own.execute('fourth')),
          preparePostgres(connection, APP),
        ];
        await Promise.all(work.map(failureOf));
        const error = await failureOf(db.execute('last'));
        expect(logins).toHaveLength(6);
        await expect.poll(() => sockets.size).toBe(0);
        expect(error).toMatchObject({ outcomeUnknown: false });
        expect(sent.flat().filter((query) => query !== SET)).toEqual([]);
      });
    },
  );

  it('says in its own words that a connection was lost before it got any work', async () => {
    answerToSet = (socket) => socket.destroy();
    await withConnection(async (connection) => {
      const words = 'the connection to Postgres was lost while it was being made';
      expect((await failureOf(preparePostgres(connection, APP))).message).toBe(words);
      keepValuesOutOfErrors(connection.db);
      const error = await failureOf(connection.db.execute('first'));
      expect(error.message).toBe(`Postgres query failed (${words}): first`);
      expect(error).toMatchObject({ outcomeUnknown: false });
    });
    expect(sent).toEqual([[SET], [SET]]);
  });

  it('is not stopped by a connection that ends in the same moment in which it is made', async () => {
    answerToLogin = (socket) => socket.end(Buffer.concat([LOGGED_IN, refusal('FATAL', '57P01')]));
    await withConnection(async ({ db }) => {
      keepValuesOutOfErrors(db);
      expect(await failureOf(db.execute('first'))).toMatchObject({ code: '57P01' });
    });
    expect(sent.flat()).not.toContain('first');
  });

  // The pool makes a new connection for work that has waited already, so the two times can cross.
  it.each<[string, (connection: PostgresConnection) => PromiseLike<unknown>]>([
    ['a single change', ({ db }) => db.execute('late work')],
    ['a transaction', ({ db }) => db.transaction((own) => own.execute('late work'))],
    ['a start', ({ exclusively }) => exclusively(({ db }) => db.execute('late work'))],
  ])(
    'does not send %s that stopped waiting before the answer, and keeps the connection',
    async (_what, start) => {
      await withConnection(async (connection) => {
        const { db } = connection;
        let ready = 0;
        /** Takes every connection that the pool can have, at the same time. */
        const useAll = (until: readonly Promise<void>[]): Promise<unknown>[] =>
          until.map((end) =>
            db.transaction(async () => {
              ready += 1;
              await end;
            }),
          );
        let close = (): void => undefined;
        const closed = new Promise<void>((_resolve, reject) => {
          close = () => {
            reject(new Error('made-up failure'));
          };
        });
        let finish = (): void => undefined;
        const finished = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const [failing, ...others] = useAll([closed, ...Array<Promise<void>>(9).fill(finished)]);
        await expect.poll(() => ready).toBe(10);

        let isOver = false;
        const late = failureOf(start(connection)).finally(() => {
          isOver = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        let made: Socket | undefined;
        answerToSet = (socket) => {
          made = socket;
        };
        close();
        await expect(failing).rejects.toThrow('made-up failure');
        await expect.poll(() => made).toBeDefined();
        expect(isOver).toBe(false);
        const error = await late;
        expect(inspect(error)).toContain('no free connection to Postgres within 1 seconds');
        answerToSet = (socket) => void socket.write(DONE);
        made?.write(DONE);
        finish();
        await Promise.all(others);

        ready = 0;
        let end = (): void => undefined;
        const all = useAll(
          Array<Promise<void>>(10).fill(
            new Promise((resolve) => {
              end = resolve;
            }),
          ),
        );
        await expect.poll(() => ready).toBe(10);
        end();
        await Promise.all(all);
        expect(sent.flat()).not.toContain('late work');
      }, 1_000);
    },
  );
});
