import { ProblemError, type AccessRepository, type Logger, type ProblemCode } from '@unlisted/core';
import type { DatabaseOptions } from '@unlisted/db';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { compose, type Adapters, type Container } from './compose.js';
import { parseAddress } from './config-addresses.js';
import type { AppConfig } from './config.js';

/** The parts of an open database that the server uses. */
export interface OpenDatabase {
  readonly accessRepository: AccessRepository;
  readonly close: () => Promise<void>;
}

export interface ServerParts extends Omit<Adapters, 'accessRepository'> {
  /** Recorded in the database with each migration. */
  readonly appVersion: string;
  readonly openDatabase: (options: DatabaseOptions) => Promise<OpenDatabase>;
  /** Tests use shorter times. */
  readonly stopLimits?: StopLimits;
}

export interface StopLimits {
  /** How long requests in progress may take before their connections are cut. */
  readonly requestsMs: number;
  /** How long each of the two later steps may take: cutting connections, and closing the database. */
  readonly closeMs: number;
}

/** At most 8 seconds in all, because containers are usually killed 10 seconds after the signal. */
const STOP_LIMITS: StopLimits = { requestsMs: 5_000, closeMs: 1_500 };

export interface RunningServer {
  readonly container: Container;
  /** Where the server answers, for example `http://127.0.0.1:3000`. */
  readonly address: string;
  /** Always settles within the stop limits. Call it once. */
  readonly stop: () => Promise<void>;
}

/** Opens the database, then answers requests. If any step fails, nothing is left open. */
export async function startServer(config: AppConfig, parts: ServerParts): Promise<RunningServer> {
  const { openDatabase, appVersion, stopLimits = STOP_LIMITS, ...adapters } = parts;
  const { clock, logger } = adapters;
  // Said beforehand, because waiting for a SQLite file blocks the process, timers included.
  logger.info(
    'Opening the database. This can take a while if another start is using it, if it has to be ' +
      'migrated, or if its server does not answer',
  );
  const database = await openDatabase({
    url: config.databaseUrl,
    clock,
    appVersion,
    logger,
  }).catch((error: unknown) => {
    // Without the original as its `cause`, so that printing this error cannot show it.
    throw whyUnavailable(error, config.databaseUrl);
  });
  try {
    const container = compose(config, { ...adapters, accessRepository: database.accessRepository });
    const app = buildApp(container);
    const address = await app
      .listen({ port: config.port, host: config.listenAddress })
      .catch((error: unknown) => {
        throw whyNotListening(error);
      });
    logger.info('Unlisted server started', {
      port: config.port,
      listensOn: describeInterface(config.listenAddress),
    });
    return {
      container,
      address,
      stop: async () => {
        try {
          await closeApp(app, stopLimits, logger);
        } finally {
          await closeDatabase(database, stopLimits);
        }
      },
    };
  } catch (error) {
    await database.close().catch(() => {
      logger.warn('Could not close the database after a failed start');
    });
    throw error;
  }
}

/** In words, because the log holds no addresses. */
function describeInterface(listenAddress: string): string {
  const text = parseAddress(listenAddress)?.text ?? '';
  if (text === '0.0.0.0' || text === '::') return 'every interface';
  if (text === '::1' || text.startsWith('127.')) return 'this machine only';
  return 'the interface in LISTEN_ADDRESS';
}

/** The system's own error repeats the address, so it is neither quoted nor kept as the `cause`. */
function whyNotListening(error: unknown): unknown {
  if (!(error instanceof Error && 'syscall' in error && error.syscall === 'listen')) return error;
  const code = findCode(error);
  return Object.assign(explainListenCode(code), { code });
}

function explainListenCode(code: string | undefined): ProblemError {
  switch (code) {
    case 'EADDRINUSE':
      return new ProblemError(
        'START-11',
        'The server cannot listen on the port in PORT (EADDRINUSE), because another program uses ' +
          'it. Stop that program, or choose another port',
      );
    case 'EACCES':
      return new ProblemError(
        'START-12',
        'The server is not allowed to listen on the port in PORT (EACCES). Ports below 1024 often ' +
          'need special rights: choose a higher one, such as 3000',
      );
    case 'EADDRNOTAVAIL':
    case 'EAFNOSUPPORT': // An IPv6 address where IPv6 is turned off.
      return new ProblemError(
        'START-13',
        `The server cannot listen on the address in LISTEN_ADDRESS (${code}), because this machine ` +
          'does not have it. Inside a container, use an address of the container, or 0.0.0.0 for ' +
          'all of them',
      );
    default:
      return new ProblemError(
        'START-14',
        `The server cannot listen${code === undefined ? '' : ` (${code})`}. ` +
          'Check LISTEN_ADDRESS and PORT',
      );
  }
}

/** Stops accepting, lets the requests in progress finish, and cuts what is left after the limit. */
async function closeApp(
  app: FastifyInstance,
  { requestsMs, closeMs }: StopLimits,
  logger: Logger,
): Promise<void> {
  const closing = app.close();
  if (await settlesWithin(requestsMs, closing)) return;
  logger.warn('Cut the connections that were still open when the server had to stop');
  app.server.closeAllConnections();
  await settlesWithin(closeMs, closing);
}

async function closeDatabase(database: OpenDatabase, { closeMs }: StopLimits): Promise<void> {
  if (!(await settlesWithin(closeMs, database.close()))) {
    throw new Error('The database did not close in time');
  }
}

/** False when the time runs out first. A failure of the work is passed on. */
async function settlesWithin(limitMs: number, work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, limitMs, false);
  });
  try {
    return await Promise.race([work.then(() => true), timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The database layer's own errors are written for the operator and are repeated. Errors from the
 * system, a driver or a query can hold the address, a path or a stored value, so only their code is.
 */
function whyUnavailable(error: unknown, url: string): ProblemError {
  if (error instanceof ProblemError || isWrittenForTheOperator(error, url)) {
    return new ProblemError(problemOf(error), `The database cannot be opened: ${error.message}`);
  }
  const code = findCode(error);
  return new ProblemError(
    code === 'ERR_INVALID_URL' ? 'START-15' : 'START-09',
    `The database cannot be opened${code === undefined ? '' : ` (${code})`}. ` +
      'Check DATABASE_URL, and that the user the server runs as can reach and change the database.',
  );
}

/**
 * What the driver says, and what the database layer says after a wait, when the app never got to the
 * database. They are plain errors, and so are the ones about what is in the database.
 */
const NOT_REACHED =
  /^(?:SASL: |Connection terminated|The server does not support SSL|There was an error establishing an SSL|no connection to Postgres|no answer)/;

function problemOf(error: Error): ProblemCode {
  if (error instanceof ProblemError) return error.problemCode;
  return NOT_REACHED.test(error.message) ? 'START-09' : 'START-10';
}

/** Matches the start of an absolute or relative path, but not `sqlite:<path>` in an explanation. */
const PATH = /(?:^|[\s'"(])(?:\.{0,2}\/|[A-Za-z]:\\)/;

function isWrittenForTheOperator(error: unknown, url: string): error is Error {
  return (
    error instanceof Error &&
    // Drivers and Drizzle use classes of their own, or add a code.
    error.constructor === Error &&
    !('code' in error) &&
    !PATH.test(error.message) &&
    // The driver quotes a setting it does not accept. Our own messages quote nothing.
    !error.message.includes('"') &&
    (url === '' || !error.message.includes(url))
  );
}

/** Drizzle wraps the driver's error, so the code can be further down. */
function findCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if ('code' in current && typeof current.code === 'string' && /^\w+$/.test(current.code)) {
      return current.code;
    }
    current = current.cause;
  }
  return undefined;
}
