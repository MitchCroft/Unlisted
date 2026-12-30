import type { Logger } from '@unlisted/core';
import pg from 'pg';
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
    const timeUp = new Promise<'time up'>((resolve) => {
      timer = setTimeout(resolve, this.limitMs, 'time up');
    });
    const answer = Promise.resolve(send()).then((result) => ({ result }));
    try {
      const first = await Promise.race([answer, timeUp]);
      if (first !== 'time up') {
        this.unanswered.delete(query);
        return first.result;
      }
    } finally {
      clearTimeout(timer);
    }
    // An answer that comes from here on does not count. After a wait for a standby server was ended,
    // Postgres says that a change was saved, although the standby server may not have it.
    throw await this.giveUp(client, query);
  }

  /** Returns what the query fails with. By then nobody can get the connection any more. */
  private async giveUp(client: pg.PoolClient, query: string): Promise<Error> {
    // A pooler can end the query only while the app still holds the connection.
    const wasAsked = await askToEnd(client as Connected, Math.min(this.limitMs, ASK_LIMIT_MS));
    void (client as Connected).end();
    this.log(query, wasAsked);
    return noAnswer(this.limitMs);
  }

  private log(query: string, wasAsked: boolean): void {
    if (this.unanswered.has(query)) return;
    this.unanswered.add(query);
    this.logger.warn(
      'Postgres did not answer a query in time. ' +
        (wasAsked
          ? 'The app asked Postgres to end it, and closed the connection. '
          : 'The app could not ask Postgres to end it, so it may go on there. The app closed the ' +
            'connection. ') +
        'If this was a change, it may have been saved all the same. Look for what holds Postgres ' +
        'up, such as a lock, a standby server that is away, or a proxy in between',
      { query: kindOf(query), limitMs: this.limitMs },
    );
  }
}

/** What the log may show of a query: what it does, and to which table. The names are the schema's. */
function kindOf(query: string): string {
  const [first, change, , read] =
    /^((?:insert into|update|delete from) "\w+")|^(select)\b.*? from ("\w+")|^\w+/is.exec(query) ??
    [];
  return change ?? (read === undefined ? (first ?? 'unknown') : `select from ${read}`);
}

const textOf = (config: string | pg.QueryConfig): string =>
  typeof config === 'string' ? config : config.text;

/** How long to wait until the request to end a query has been dealt with. */
const ASK_LIMIT_MS = 5_000;

/** What the pool hands out is the driver's `Client`. These are missing in its types. */
type Connected = pg.PoolClient &
  pg.Client & {
    readonly processID: unknown;
    readonly secretKey: unknown;
    readonly sslNegotiation: unknown;
  };

/** The driver's own connection, without a login. These are missing in its types too. */
type Wire = pg.Connection & {
  connect(portOrPath: number | string, host?: string): void;
  requestSsl(): void;
  cancel(processId: number, secretKey: number): void;
};

/**
 * Asks the server to end the query, and says whether it has taken the request. A server does not
 * notice that the app is gone while the query waits, for a lock or for a standby server. It would keep
 * the connection, and with each new try one more, until it accepts no others.
 *
 * Postgres takes this request on a connection of its own, without a login. The connection is encrypted
 * when that of the query is, by the driver and with the same checks. If that fails, nothing is sent.
 */
function askToEnd(client: Connected, limitMs: number): Promise<boolean> {
  const { host, port, ssl, sslNegotiation, processID, secretKey } = client;
  return new Promise((resolve) => {
    if (typeof processID !== 'number' || typeof secretKey !== 'number') {
      resolve(false);
      return;
    }
    const settings: pg.ConnectionConfig & Pick<Connected, 'sslNegotiation'> = {
      ssl,
      sslNegotiation,
    };
    const wire = new pg.Connection(settings) as Wire;
    let isSent = false;
    const send = (): void => {
      wire.cancel(processID, secretKey);
      isSent = true;
    };
    const timer = setTimeout(() => {
      wire.stream.destroy();
      resolve(false);
    }, limitMs);
    // The entry about the query says whether the request was made.
    wire.on('error', () => undefined);
    // The server closes the connection when it has dealt with the request.
    wire.once('end', () => {
      clearTimeout(timer);
      resolve(isSent);
    });
    wire.once('connect', () => {
      if (!ssl) send();
      else if (sslNegotiation !== 'direct') wire.requestSsl();
    });
    // Only once the certificate has been checked.
    wire.once('sslconnect', () => wire.stream.once('secureConnect', send));
    if (host.startsWith('/')) wire.connect(`${host}/.s.PGSQL.${String(port)}`);
    else wire.connect(port, host);
  });
}
