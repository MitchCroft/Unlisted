import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import type { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

/**
 * A small pooler for tests: a program between the app and Postgres that has a few sessions on the server
 * and shares them between the connections it gets, as PgBouncer does. It lets everybody in.
 */

/** A session on the server. It answers one request, which ends where the client waits for an answer. */
export type ServerSession = (request: Buffer) => Promise<Uint8Array>;

export interface PoolerOptions {
  /** How long a connection keeps a session of the server, as `pool_mode` of PgBouncer says it. */
  readonly mode: 'session' | 'transaction';
  /** Which session is given out next: the one that was used last, or the one that was not used longest. */
  readonly next: 'last used' | 'in turn';
  /** How many connections it takes at the same time, as `max_client_conn` says it. Otherwise any number. */
  readonly places?: number;
}

/** The sessions of one pooler that nobody has at the moment. */
class FreeSessions {
  private readonly free: ServerSession[];

  constructor(
    sessions: readonly ServerSession[],
    private readonly next: PoolerOptions['next'],
  ) {
    this.free = [...sessions];
  }

  async take(): Promise<ServerSession> {
    let session = this.free.shift();
    while (session === undefined) {
      await wait(1);
      session = this.free.shift();
    }
    return session;
  }

  giveBack(session: ServerSession): void {
    if (this.next === 'in turn') this.free.push(session);
    else this.free.unshift(session);
  }
}

/**
 * Runs poolers behind one address, on a port of its own. Each one has the sessions of one list and knows
 * nothing of the others. They get the connections in turn, as from a load balancer. The address has no
 * name of a database: the sessions decide.
 */
export async function withPoolers(
  sessions: readonly (readonly ServerSession[])[],
  { mode, next, places = Infinity }: PoolerOptions,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const poolers = sessions.map((own) => new FreeSessions(own, next));
  const sockets = new Set<Socket>();
  /** What each connection has to do until it is over. */
  const ends: Promise<void>[] = [];
  let open = 0;
  const server = createServer((socket) => {
    const pooler = poolers.shift();
    if (pooler === undefined) throw new Error('No pooler was given');
    poolers.push(pooler);
    sockets.add(socket);
    socket.on('error', () => undefined);
    if (open >= places) {
      socket.once('data', () => socket.end(FULL));
      return;
    }
    open += 1;
    socket.once('close', () => {
      open -= 1;
    });
    socket.once('data', () => {
      let session: ServerSession | undefined;
      let rest: Buffer = Buffer.alloc(0);
      let last = Promise.resolve();
      const answer = async (request: Buffer): Promise<void> => {
        session ??= await pooler.take();
        const reply = await session(request);
        if (mode === 'transaction' && isBetweenTransactions(reply)) {
          pooler.giveBack(session);
          session = undefined;
        }
        socket.write(reply);
      };
      socket.on('data', (data) => {
        const { requests, left } = splitRequests(Buffer.concat([rest, data]));
        rest = left;
        for (const request of requests) last = last.then(() => answer(request));
      });
      ends.push(
        once(socket, 'close').then(async () => {
          await last;
          if (session === undefined) return;
          await session(DISCARD_ALL);
          pooler.giveBack(session);
        }),
      );
      socket.write(LOGGED_IN);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`postgres://app@127.0.0.1:${String((server.address() as AddressInfo).port)}/x`);
  } finally {
    const closed = once(server, 'close');
    server.close();
    for (const socket of sockets) socket.destroy();
    await closed;
    await Promise.all(ends);
  }
}

/** The one session of the in-process Postgres. */
export const pgliteSession =
  (client: PGlite): ServerSession =>
  (request) =>
    client.execProtocolRaw(request);

/** Sessions on a real server. The driver logs in, and then hands over its connection. */
export async function withServerSessions(
  url: string,
  count: number,
  run: (sessions: ServerSession[]) => Promise<void>,
): Promise<void> {
  const clients = Array.from({ length: count }, () => new pg.Client({ connectionString: url }));
  await Promise.all(clients.map((client) => client.connect()));
  const streams = clients.map((client) => {
    client.on('error', () => undefined);
    const { stream } = (client as unknown as { connection: { stream: Socket } }).connection;
    stream.removeAllListeners('data');
    return stream;
  });
  try {
    await run(streams.map((stream) => (request) => ask(stream, request)));
  } finally {
    for (const stream of streams) stream.destroy();
  }
}

function ask(stream: Socket, request: Buffer): Promise<Uint8Array> {
  return new Promise((resolve) => {
    let reply = Buffer.alloc(0);
    const read = (data: Buffer): void => {
      reply = Buffer.concat([reply, data]);
      if (!reply.subarray(-6, -1).equals(READY)) return;
      stream.off('data', read);
      resolve(reply);
    };
    stream.on('data', read);
    stream.write(request);
  });
}

/** One message of the Postgres protocol: a letter, the length and the content. */
function message(type: string, content: string): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(content.length + 4, 1);
  return Buffer.concat([head, Buffer.from(content, 'latin1')]);
}

const LOGGED_IN = Buffer.concat([message('R', '\0\0\0\0'), message('Z', 'I')]);
/** What a server or a pooler says when it does not let somebody in. */
export const refusal = (code: string, words: string): Buffer =>
  message('E', `SFATAL\0VFATAL\0C${code}\0M${words}\0\0`);
/** In the words of PgBouncer, which has no code of its own for this. */
const FULL = refusal('08P01', 'no more connections allowed (max_client_conn)');
const DISCARD_ALL = message('Q', 'DISCARD ALL\0');

/** Every reply ends with this and one letter, which says whether a transaction is open. */
const READY = message('Z', 'I').subarray(0, -1);
const isBetweenTransactions = (reply: Uint8Array): boolean =>
  String.fromCharCode(reply.at(-1) ?? 0) === 'I';

/** A request ends with a query (`Q`), or with `S` after several messages. The rest is not complete. */
function splitRequests(data: Buffer): { requests: Buffer[]; left: Buffer } {
  const requests: Buffer[] = [];
  let start = 0;
  let end = 0;
  while (end + 5 <= data.length && end + 1 + data.readInt32BE(end + 1) <= data.length) {
    const type = String.fromCharCode(data[end] ?? 0);
    end += 1 + data.readInt32BE(end + 1);
    if (type !== 'Q' && type !== 'S') continue;
    requests.push(data.subarray(start, end));
    start = end;
  }
  return { requests, left: data.subarray(start) };
}
