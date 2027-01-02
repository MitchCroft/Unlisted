import { createServer, type AddressInfo, type Socket } from 'node:net';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from './open-database.js';
import { connectPostgres } from './postgres.js';
import { APP } from './test-support.js';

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

/** What a real server and a real network do is in `postgres-server.test.ts`. */
describe('[logging] a Postgres connection that fails outside a query', () => {
  let sockets: Socket[];
  let logger: RecordingLogger;
  let url: string;
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    socket.once('data', () => {
      socket.write(LOGGED_IN);
      socket.on('data', () => socket.write(DONE));
    });
  });

  beforeEach(async () => {
    sockets = [];
    logger = new RecordingLogger();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    url = `postgres://made-up-user:made-up-password@127.0.0.1:${String(port)}/made-up-name`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const stopped = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    await stopped;
  });

  const words = 'made-up-user may not use made-up-name on 127.0.0.1 with made-up-password';
  const fatal = message('E', Buffer.from(`SFATAL\0VFATAL\0C57P01\0M${words}\0\0`));

  it.each([
    [
      'the server ends it, and says why',
      (socket: Socket) => void socket.end(fatal),
      { error: 'DatabaseError', code: '57P01' },
    ],
    [
      'it is reset',
      (socket: Socket) => void socket.resetAndDestroy(),
      { error: 'Error', code: 'ECONNRESET' },
    ],
    ['it only ends', (socket: Socket) => void socket.end(), { error: 'Error' }],
  ])('says once what kind of error it was when %s', async (_how, lose, fields) => {
    const { db, close } = connectPostgres(url, logger);
    try {
      await db.execute('select 1');
      for (const socket of sockets) lose(socket);
      await expect.poll(() => logger.entries.length, { timeout: 4_000 }).toBeGreaterThan(0);
      // On a new connection, so the old one is gone with all that it had to say.
      await db.execute('select 1');
    } finally {
      await close();
    }
    // The whole entry, so that it has no words of the error.
    expect(logger.entries).toEqual([
      { level: 'warn', message: 'Lost a Postgres connection', fields },
    ]);
  });

  it('says what kind of error it was when a failed start cannot close its connections', async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.spyOn(pg.Pool.prototype, 'end')
      // That of the connections that a start only compares.
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new RangeError(words), { code: 'EMADEUP' }));
    const start = openDatabase({ url, ...APP, logger });
    // The start fails with its own reason all the same.
    await expect(start).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await expect
      .poll(() => logger.entries)
      .toEqual([
        {
          level: 'warn',
          message: 'Could not close the database after a failed start',
          fields: { error: 'RangeError', code: 'EMADEUP', problemCode: 'APP-02' },
        },
      ]);
  });
});
