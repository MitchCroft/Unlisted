import { isIPv6 } from 'node:net';
import { ProblemError, describeError } from '@unlisted/core';
import pg from 'pg';
import { isNeverConnected } from './postgres-errors.js';

/**
 * `%` comes first, because the others bring new ones. With a plain space in the address, the driver reads
 * some of the others wrongly.
 */
const HOW_TO_WRITE =
  '. In the user and the password, write % as %25 first, and then a space as %20, @ as %40, / as %2F, ' +
  '? as %3F, # as %23 and : as %3A. Leave the : and the @ between the parts as they are';

/**
 * Refuses an address that the driver cannot use, or would read in another way than it is meant. The
 * driver reads it only when it connects, and what it throws then can hold the whole address, with the
 * password.
 */
export function checkAddress(connectionString: string): void {
  if (hidesTheServer(connectionString)) {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL has an @ after the first /, ? or # behind postgres://, so a part of the password ' +
        `could be taken for the name of the server${HOW_TO_WRITE}`,
    );
  }
  let client: pg.Client;
  try {
    // Reads the address and the files that it names, and connects to nothing.
    client = new pg.Client({ connectionString });
  } catch (error) {
    const origin = describeError(error);
    throw new ProblemError(
      'START-15',
      'DATABASE_URL begins as it should, but the rest cannot be used' +
        (origin.code === undefined ? '' : ` (${origin.code})`),
      origin,
    );
  }
  const { host, port } = client;
  // Only an IPv6 address has one of these. Mostly the : and the @ between the parts are written as %3A
  // and %40 too, so that the driver takes the login for a part of the name. It takes only one server.
  if (/[@:%]/.test(host) && !isIPv6(host) && !isSocket(host)) {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL has an @, a : or a % in the name of the server, so a part of the password may be ' +
        `in that name${HOW_TO_WRITE}`,
    );
  }
  // The driver keeps a word that it does not know, such as "require" or "false", and takes it as a wish
  // for TLS. If the server has TLS, it then throws where nothing can catch it.
  const ssl: unknown = client.ssl;
  if (typeof ssl === 'string') {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL has a value for ssl that cannot be used. Write sslmode=disable instead for a ' +
        'connection without TLS, or sslmode=verify-full for one with TLS',
    );
  }
  // The driver throws for such a port, and its time limit for the connection does so again later, where
  // nothing can catch it. For a socket, the port is only a part of the name of a file.
  if (!isSocket(host) && !(port >= 1 && port <= 65_535)) {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL has a port that is out of range. It has to be a number from 1 to 65535',
    );
  }
}

/** The driver takes such a name for a folder on this machine. */
const isSocket = (host: string): boolean => host.startsWith('/');

/** The options of the driver whose value can have an `@`. */
const MAY_HAVE_AT =
  /^(?:user|password|host|options|(?:fallback_)?application_name|ssl(?:cert|key|rootcert))=[^#]*$/;

/**
 * Whether an `@` comes after what the driver takes for the server, which ends at the first `/`, `?` or
 * `#`. That may be the `@` before the real server. Then what the driver would ask a name server for is
 * a part of the password, or the user.
 */
function hidesTheServer(address: string): boolean {
  const [, server, rest = ''] = /^\w+:\/\/([^/?#]*)(.*)$/s.exec(address) ?? [];
  // With nothing before it, no part of the address is taken for the server.
  if (server === '') return false;
  const [path = '', ...options] = rest.split(/[?&]/);
  return path.includes('@') || options.some((one) => one.includes('@') && !MAY_HAVE_AT.test(one));
}

const NOT_LIKE_POSTGRES =
  'Something answers at the address in DATABASE_URL, but not as Postgres does. Another program may ' +
  'use that port, such as a web server, or Postgres may not be ready yet';
const NO_TLS = 'DATABASE_URL asks for TLS, but the Postgres server does not offer it';
const NO_PASSWORD = 'Postgres asks for a password, but DATABASE_URL has none, or an empty one';
const NO_FREE_PLACE =
  'Postgres, or a pooler in front of it such as PgBouncer, has no free place for another connection';

/**
 * What the driver says, without a code, when the app never gets to Postgres, and what that means. Its
 * words are compared and never repeated. If a new version of the driver changes them, the log has only
 * the class of the error, and a test of `start-server.ts` fails.
 */
const MEANINGS: ReadonlyMap<string, string> = new Map([
  ['Connection terminated unexpectedly', NOT_LIKE_POSTGRES],
  ['There was an error establishing an SSL connection', NOT_LIKE_POSTGRES],
  ['The server does not support SSL connections', NO_TLS],
  // The driver takes an empty password for none.
  ['SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string', NO_PASSWORD],
]);

/**
 * Says in the app's own words why the first connection failed. An error that is not known here is
 * given back as it is: only its class and its code are for the log.
 */
export function explainNotReached(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  if (isNeverConnected(error)) return new ProblemError('START-09', error.message);
  if (hasNoFreePlace(error)) {
    const origin = describeError(error);
    return new ProblemError('START-09', `${NO_FREE_PLACE} (${origin.code ?? ''})`, origin);
  }
  const meaning = MEANINGS.get(error.message);
  return meaning === undefined ? error : new ProblemError('START-09', meaning);
}

/**
 * What PgBouncer 1.22, 1.24 and 1.25 say when they take no more connections. Their code, 08P01, is the one for
 * nearly everything that they refuse. As above, the words are compared and never repeated.
 */
const POOLER_IS_FULL = /\(max_(?:client_conn|(?:db|user)_client_connections)\)$/;

/** Whether Postgres, or a pooler in front of it, only has no place for another connection just now. */
export function hasNoFreePlace(error: unknown): boolean {
  const { code } = describeError(error);
  if (code === '53300') return true;
  return code === '08P01' && error instanceof Error && POOLER_IS_FULL.test(error.message);
}
