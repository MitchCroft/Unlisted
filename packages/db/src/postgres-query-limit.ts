import { connect } from 'node:net';
import type { Logger } from '@unlisted/core';
import type pg from 'pg';
import { noAnswer } from './postgres-errors.js';

/** The two ways in which the pool and Drizzle call the driver. */
type Query = (
  config: string | pg.QueryConfig,
  values?: unknown[],
  callback?: (error: unknown, result?: unknown) => void,
) => Promise<unknown> | undefined;

/**
 * Gives up a query that gets no answer in time, and closes its connection. Without this it would keep
 * the connection for as long as that stays open, and the app has only a few of them.
 *
 * The driver has a limit of its own, but it leaves the connection open, so the rollback of a
 * transaction would wait for as long again.
 */
export class QueryLimit {
  private readonly unlimited = new WeakSet<pg.PoolClient>();
  /** The texts of the queries that were given up and have not been answered since. */
  private readonly unanswered = new Set<string>();

  constructor(
    private readonly limitMs: number,
    private readonly logger: Logger,
  ) {}

  /** For a connection that has just been made. */
  apply(client: pg.PoolClient): void {
    const send = client.query.bind(client) as Query;
    const limited: Query = (config, values, callback) => {
      const answer = this.unlimited.has(client)
        ? Promise.resolve(send(config, values))
        : this.ask(client, () => send(config, values), textOf(config));
      if (callback === undefined) return answer;
      answer.then((result) => {
        callback(undefined, result);
      }, callback);
      return undefined;
    };
    client.query = limited as typeof client.query;
  }

  /** For work that can take long. Close the connection afterwards. */
  lift(client: pg.PoolClient): void {
    this.unlimited.add(client);
  }

  private async ask(
    client: pg.PoolClient,
    send: () => Promise<unknown> | undefined,
    query: string,
  ): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const timeUp = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.log(query);
        giveUp(client);
        reject(noAnswer(this.limitMs));
      }, this.limitMs);
    });
    try {
      const result = await Promise.race([send(), timeUp]);
      this.unanswered.delete(query);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  private log(query: string): void {
    if (this.unanswered.has(query)) return;
    this.unanswered.add(query);
    this.logger.warn(
      'Postgres did not answer a query in time. The app closed the connection and opens a new one ' +
        'when it needs it. If this was a change, it may have been saved all the same. Look for what ' +
        'holds Postgres up, such as a lock, a standby server that is away, or a proxy in between',
      { query: kindOf(query), limitMs: this.limitMs },
    );
  }
}

/** What the log may show of a query: what it does, and to which table. The names are the schema's. */
function kindOf(query: string): string {
  return /^(?:insert into|update|delete from) "\w+"|^\w+/i.exec(query)?.[0] ?? 'unknown';
}

const textOf = (config: string | pg.QueryConfig): string =>
  typeof config === 'string' ? config : config.text;

/** How long the request to end a query may take. */
const CANCEL_LIMIT_MS = 10_000;

/** What the pool hands out is the driver's `Client`. The two numbers are missing in its types. */
type Connected = pg.PoolClient &
  pg.Client & { readonly processID: unknown; readonly secretKey: unknown };

function giveUp(client: pg.PoolClient): void {
  const connected = client as Connected;
  cancel(connected);
  // With a query under way this closes the connection at once.
  void connected.end();
}

/**
 * Asks the server to end the query. A server does not notice that the app is gone while the query
 * waits, for a lock or for a standby server. It would keep the connection, and with each new try one
 * more, until it accepts no others. Postgres takes this request on a connection of its own, without a
 * login and always without encryption. The two numbers are good for nothing but this one connection.
 *
 * It is only a request. When it does not arrive, for example because of a proxy, the query is given up
 * all the same and is in the log already, so nobody hears of it.
 */
function cancel({ host, port, processID, secretKey }: Connected): void {
  if (typeof processID !== 'number' || typeof secretKey !== 'number') return;
  const request = Buffer.alloc(16);
  [request.length, 80_877_102, processID, secretKey].forEach((value, index) => {
    request.writeInt32BE(value, 4 * index);
  });
  const socket = host.startsWith('/')
    ? connect(`${host}/.s.PGSQL.${String(port)}`)
    : connect(port, host);
  socket.on('error', () => undefined);
  socket.setTimeout(CANCEL_LIMIT_MS, () => socket.destroy());
  socket.unref();
  socket.end(request);
}
