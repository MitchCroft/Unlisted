import { writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { TLSSocket } from 'node:tls';
import { inspect } from 'node:util';
import { asAccountId } from '@unlisted/core';
import { RecordingLogger, createSelfSignedCertificate } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgresQueryError, keepValuesOutOfErrors } from './postgres-errors.js';
import { connectPostgres, type PostgresConnection } from './postgres.js';
import * as schema from './schema/postgres.js';
import { seedAccounts, withTempFolder } from './test-support.js';

/** Also how long the request to end a query may take, so it must be enough on a busy machine. */
const LIMIT_MS = 400;
const ENCRYPTED_LIMIT_MS = 1_000;
const marker = 'marker-7d2e';
const marked = seedAccounts([asAccountId(marker)]);

/** One message of the Postgres protocol. */
function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

const READY = message('Z', Buffer.from('I'));
const DONE = Buffer.concat([message('C', Buffer.from('SELECT 0\0')), READY]);
/** What a request to end a query starts with: its length, and the number that stands for it. */
const CANCEL = Buffer.from([0, 0, 0, 16, 4, 210, 22, 46]);
const ASK_FOR_TLS = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

const certificate = createSelfSignedCertificate();
const otherCertificate = createSelfSignedCertificate();

interface CancelRequest {
  readonly bytes: Buffer;
  readonly encrypted: boolean;
  /** Whether the connection of the query was still open when the request came. A pooler needs that. */
  readonly inTime: boolean;
}

/** Locks and long migrations need a real server: see `postgres-server.test.ts`. */
describe('[query-limit] a Postgres server that takes queries and never answers', () => {
  const sockets = new Set<Socket>();
  /** What holds one of these gets no answer. */
  let unanswered: readonly string[] = [];
  let queries: string[] = [];
  let cancelRequests: CancelRequest[] = [];
  /** The connections for queries, by the number that the server gave each one. */
  let connections = new Map<number, Duplex>();
  /** What the server does with a request to end a query, once it has it. */
  let onCancel = (_query: Duplex | undefined, request: Duplex): void => {
    request.end();
  };
  /** The certificate for each connection that asks for one, in this order. Without one it says no. */
  let certificates: (typeof certificate)[] = [];

  const serve = (socket: Duplex, encrypted: boolean): void => {
    socket.on('error', () => undefined);
    socket.once('data', (first: Buffer) => {
      // The second one begins with the encryption at once, which Postgres can do since version 17.
      const isDirect = first[0] === 0x16;
      if (first.equals(ASK_FOR_TLS) || isDirect) {
        const own = certificates.shift();
        if (isDirect) {
          socket.pause();
          socket.unshift(first);
        } else socket.write(own === undefined ? 'N' : 'S');
        if (own === undefined) serve(socket, false);
        else {
          const { certificatePem: cert, privateKeyPem: key } = own;
          const ALPNProtocols = ['postgresql'];
          serve(new TLSSocket(socket, { isServer: true, cert, key, ALPNProtocols }), true);
        }
        return;
      }
      if (first.subarray(0, 8).equals(CANCEL)) {
        const query = connections.get(first.readInt32BE(8));
        const inTime = query?.destroyed === false && !query.readableEnded;
        cancelRequests.push({ bytes: first, encrypted, inTime });
        onCancel(query, socket);
        return;
      }
      const id = connections.size + 1;
      connections.set(id, socket);
      const key = Buffer.alloc(8);
      key.writeInt32BE(id, 0);
      key.writeInt32BE(-id, 4);
      socket.write(Buffer.concat([message('R', Buffer.alloc(4)), message('K', key), READY]));
      socket.on('data', (data: Buffer) => {
        const text = data.toString('latin1');
        if (text.startsWith('X')) return;
        // What the app asks on each new connection is not what these tests are about.
        if (text.includes('default_transaction_isolation')) {
          socket.write(DONE);
          return;
        }
        queries.push(text);
        if (!unanswered.some((part) => text.includes(part))) socket.write(DONE);
      });
    });
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    serve(socket, false);
  });
  let logger = new RecordingLogger();
  let url = '';

  beforeEach(async () => {
    unanswered = [];
    queries = [];
    cancelRequests = [];
    connections = new Map();
    onCancel = (_query, request) => request.end();
    certificates = [];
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

  async function withConnection(
    run: (one: PostgresConnection) => Promise<void>,
    queryLimitMs: number | undefined = LIMIT_MS,
  ): Promise<void> {
    const connection = connectPostgres(url, logger, undefined, queryLimitMs);
    keepValuesOutOfErrors(connection.db);
    try {
      await run(connection);
    } finally {
      for (const socket of sockets) socket.destroy();
      await connection.close();
    }
    expect(inspect(logger.entries, { depth: null })).not.toMatch(/made-up|127\.0\.0\.1|marker/);
  }

  async function failureOf(work: PromiseLike<unknown>): Promise<PostgresQueryError> {
    const error: unknown = await Promise.resolve(work).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    const printed = inspect(error, { depth: null, showHidden: true });
    expect(printed).not.toMatch(/made-up|127\.0\.0\.1|marker/);
    if (!(error instanceof PostgresQueryError)) throw new Error(`not a clean error: ${printed}`);
    return error;
  }

  const entry = (
    query: string,
    limitMs = LIMIT_MS,
    ending = 'The app asked Postgres to end it',
  ): unknown => ({
    level: 'warn',
    message: expect.stringContaining(
      `Postgres did not answer a query in time. ${ending}`,
    ) as string,
    fields: { query, limitMs },
  });
  const notAsked = 'The app could not ask Postgres to end it, so it may go on there';

  it('fails the query, says that a change may have been saved, and leaves one entry', async () => {
    unanswered = ['insert into'];
    await withConnection(async ({ db }) => {
      const error = await failureOf(db.insert(schema.account).values(marked));
      expect(error.message).toContain(
        'No clear answer from Postgres (no answer within 0.4 seconds), so any changes may or may ' +
          'not have been saved: insert into "account"',
      );
      expect(error).toMatchObject({ code: undefined, outcomeUnknown: true });
      await expect.poll(() => sockets.size).toBe(0);
      expect(logger.entries).toEqual([entry('insert into "account"')]);
    });
  });

  it('answers the next query, also after more lost answers than there are connections', async () => {
    unanswered = ['lost'];
    await withConnection(async ({ db }) => {
      const work = Array.from({ length: 12 }, (_, index) =>
        index % 2 === 0 ? db.execute('lost') : db.transaction((own) => own.execute('lost')),
      );
      const errors = await Promise.all(work.map(failureOf));
      expect(errors).toHaveLength(12);
      await db.execute('select 1');
      expect(connections.size).toBe(13);
    });
  });

  it('gives up a transaction after one limit, not after another one for its rollback', async () => {
    unanswered = ['lost', 'rollback'];
    await withConnection(async ({ db }) => {
      const error = await failureOf(
        db.transaction((outer) => outer.transaction((inner) => inner.execute('lost'))),
      );
      expect(error).toMatchObject({ query: 'lost', outcomeUnknown: false });
      expect(error.message).toContain('Postgres query failed (no answer within 0.4 seconds)');
      expect(queries.join()).not.toContain('rollback');
      expect(logger.entries).toEqual([entry('lost')]);
    });
  });

  it('does not say what happened to a commit without an answer', async () => {
    unanswered = ['commit'];
    await withConnection(async ({ db }) => {
      const error = await failureOf(db.transaction((own) => own.execute('select 1')));
      expect(error).toMatchObject({ query: 'commit', outcomeUnknown: true });
    });
  });

  it('asks the server to end the query, because it would go on without the app', async () => {
    unanswered = ['lost'];
    await withConnection(async ({ db }) => {
      await db.execute('select 1');
      await failureOf(db.execute('lost'));
      const key = Buffer.alloc(8);
      key.writeInt32BE(1, 0);
      key.writeInt32BE(-1, 4);
      const bytes = Buffer.concat([CANCEL, key]);
      expect(cancelRequests).toEqual([{ bytes, encrypted: false, inTime: true }]);
    });
  });

  it('keeps the connection until the request has been dealt with, as a pooler needs it', async () => {
    unanswered = ['lost'];
    let isOver = false;
    let wasOver: boolean | undefined;
    let wasClosed: boolean | undefined;
    onCancel = (query, request) => {
      setTimeout(() => {
        wasOver = isOver;
        wasClosed = query?.destroyed === true || query?.readableEnded === true;
        request.end();
      }, LIMIT_MS / 2);
    };
    await withConnection(async ({ db }) => {
      await failureOf(db.execute('lost')).finally(() => {
        isOver = true;
      });
      expect({ wasOver, wasClosed }).toEqual({ wasOver: false, wasClosed: false });
      await expect.poll(() => sockets.size).toBe(0);
    });
  });

  it('does not wait long for the request, and says when it could not be made', async () => {
    unanswered = ['lost'];
    onCancel = () => undefined;
    await withConnection(async ({ db }) => {
      const error = await failureOf(db.execute('lost'));
      expect(error).toMatchObject({ query: 'lost', outcomeUnknown: true });
      await expect.poll(() => sockets.size).toBe(0);
      expect(logger.entries).toEqual([entry('lost', LIMIT_MS, notAsked)]);
    });
  });

  it.each([
    ['success', DONE, 'lost'],
    [
      'an error',
      Buffer.concat([message('E', Buffer.from('SERROR\0C57014\0Mmade-up\0\0')), READY]),
      'lost',
    ],
    ['success, for a commit', DONE, 'commit'],
  ])('does not count an answer that comes after the limit: %s', async (_kind, answer, lost) => {
    unanswered = [lost];
    onCancel = (query, request) => {
      query?.write(answer);
      setTimeout(() => request.end(), LIMIT_MS / 4);
    };
    await withConnection(async ({ db }) => {
      const error = await failureOf(
        lost === 'commit' ? db.transaction((own) => own.execute('select 1')) : db.execute(lost),
      );
      expect(error).toMatchObject({ query: lost, code: undefined, outcomeUnknown: true });
      expect(error.message).toContain('no answer within 0.4 seconds');
      expect(logger.entries).toEqual([entry(lost)]);
      unanswered = [];
      // Nobody may get a connection that is about to be closed.
      await Promise.all([db.execute('select 1'), db.execute('select 1')]);
      expect(connections.size).toBe(3);
      await db.transaction((own) => own.execute('select 1'));
      expect(connections.size).toBe(3);
    });
  });

  describe('over an encrypted connection', () => {
    async function withEncryption(
      run: (one: PostgresConnection) => Promise<void>,
      options = '',
    ): Promise<void> {
      await withTempFolder(async (folder) => {
        const file = join(folder, 'server.pem');
        await writeFile(file, certificate.certificatePem);
        url += `?sslmode=verify-full&sslrootcert=${encodeURIComponent(file)}${options}`;
        await withConnection(run, ENCRYPTED_LIMIT_MS);
      });
    }

    it.each([
      ['asks for it first', ''],
      ['begins with it at once', '&sslnegotiation=direct'],
    ])('encrypts the request too, when the driver %s', async (_way, options) => {
      unanswered = ['lost'];
      certificates = [certificate, certificate];
      await withEncryption(async ({ db }) => {
        await failureOf(db.execute('lost'));
        expect(cancelRequests).toMatchObject([{ encrypted: true, inTime: true }]);
        expect(logger.entries).toEqual([entry('lost', ENCRYPTED_LIMIT_MS)]);
      }, options);
    });

    it.each([
      ['has a certificate that the app does not trust', [certificate, otherCertificate]],
      ['does not encrypt', [certificate]],
    ])('sends no request, and says so, when the server %s', async (_case, given) => {
      unanswered = ['lost'];
      certificates = [...given];
      await withEncryption(async ({ db }) => {
        await failureOf(db.execute('lost'));
        expect(cancelRequests).toEqual([]);
        expect(certificates).toEqual([]);
        expect(logger.entries).toEqual([entry('lost', ENCRYPTED_LIMIT_MS, notAsked)]);
      });
    });
  });

  it('logs the same kind of query once until it is answered again, and another kind too', async () => {
    unanswered = ['insert into', 'delete from'];
    await withConnection(async ({ db }) => {
      const insert = (): PromiseLike<unknown> => db.insert(schema.account).values(marked);
      await failureOf(insert());
      // An answer to something else says nothing about it.
      await db.execute('select 1');
      await failureOf(insert());
      await failureOf(db.delete(schema.account));
      const both = [entry('insert into "account"'), entry('delete from "account"')];
      expect(logger.entries).toEqual(both);
      unanswered = [];
      await insert();
      unanswered = ['insert into'];
      await failureOf(insert());
      expect(logger.entries).toEqual([...both, entry('insert into "account"')]);
    });
  });

  it.each([
    ['select "id" from "person" where "person"."id" = $1', 'select from "person"'],
    ['SELECT count(*) FROM "account"', 'select from "account"'],
    ['update "job" set "beat" = 1', 'update "job"'],
    ['delete from "job"', 'delete from "job"'],
    ['select 1', 'select'],
    ['commit', 'commit'],
    ['(select 1)', 'unknown'],
  ])('names what a query does and its table: %s', async (query, shown) => {
    unanswered = [query];
    await withConnection(async ({ db }) => {
      await failureOf(db.execute(query));
      expect(logger.entries).toEqual([entry(shown)]);
    });
  });

  it('counts the time of each query, not of a transaction or of its connection', async () => {
    await withConnection(async ({ db }) => {
      await db.transaction(async (own) => {
        for (let step = 0; step < 4; step += 1) {
          await own.execute('select 1');
          await new Promise((resolve) => setTimeout(resolve, LIMIT_MS / 2));
        }
        await new Promise((resolve) => setTimeout(resolve, 1.5 * LIMIT_MS));
        await own.execute('select 1');
      });
      expect(connections.size).toBe(1);
      expect(logger.entries).toEqual([]);
    });
  });

  it('has no limit for the work of a start', async () => {
    unanswered = ['lost'];
    await withConnection(async ({ exclusively }) => {
      let isOver = false;
      const work = exclusively(({ db }) => db.transaction((own) => own.execute('lost')));
      const over = work.catch(() => {
        isOver = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 3 * LIMIT_MS));
      expect(isOver).toBe(false);
      for (const socket of sockets) socket.destroy();
      await over;
      expect(cancelRequests).toEqual([]);
    });
  });

  it('gives up after 60 seconds in the app', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    unanswered = ['lost'];
    const connection = connectPostgres(url, logger);
    keepValuesOutOfErrors(connection.db);
    let isOver = false;
    const failure = failureOf(connection.db.execute('lost')).finally(() => {
      isOver = true;
    });
    await vi.waitUntil(() => queries.length > 0);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await failure).message).toContain('no answer within 60 seconds');
    expect(logger.entries).toEqual([entry('lost', 60_000)]);
    await connection.close();
  });
});
