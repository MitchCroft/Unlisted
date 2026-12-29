import type { AccessRepository } from '@unlisted/core';
import type { DatabaseOptions } from '@unlisted/db';
import { buildApp } from './app.js';
import { compose, type Adapters, type Container } from './compose.js';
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

export interface RunningServer {
  readonly container: Container;
  /** Where the server answers, for example `http://127.0.0.1:3000`. */
  readonly address: string;
  readonly stop: () => Promise<void>;
}

/** Opens the database, then answers requests. If any step fails, nothing is left open. */
export async function startServer(config: AppConfig, parts: ServerParts): Promise<RunningServer> {
  const { openDatabase, appVersion, ...adapters } = parts;
  const { clock, logger } = adapters;
  const database = await openDatabase({
    url: config.databaseUrl,
    clock,
    appVersion,
    logger,
  }).catch((error: unknown) => {
    // Without the original as its `cause`, so that printing this error cannot show it.
    throw new Error(whyUnavailable(error, config.databaseUrl));
  });
  try {
    const container = compose(config, { ...adapters, accessRepository: database.accessRepository });
    const app = buildApp(container);
    const address = await app.listen({ port: config.port, host: '0.0.0.0' });
    logger.info('Unlisted server started', { port: config.port });
    return {
      container,
      address,
      stop: async () => {
        try {
          // Resolves once the requests in progress are answered, so none of them loses the database.
          await app.close();
        } finally {
          await database.close();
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

/**
 * The database layer's own errors are written for the operator and are repeated. Errors from the
 * system, a driver or a query can hold the address, a path or a stored value, so only their code is.
 */
function whyUnavailable(error: unknown, url: string): string {
  if (isWrittenForTheOperator(error, url)) return `The database cannot be opened: ${error.message}`;
  const code = findCode(error);
  return (
    `The database cannot be opened${code === undefined ? '' : ` (${code})`}. ` +
    'Check DATABASE_URL, and that the user the server runs as can reach and change the database.'
  );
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
