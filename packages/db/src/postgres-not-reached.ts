import { ProblemError, describeError } from '@unlisted/core';
import pg from 'pg';
import { isNeverConnected } from './postgres-errors.js';

/**
 * Refuses an address that the driver cannot use, or would read in another way than it is meant. The
 * driver reads it only when it connects, and what it throws then can hold the whole address, with the
 * password.
 */
export function checkAddress(connectionString: string): void {
  if (hidesTheServer(connectionString)) {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL has an @ after the first /, ? or #, so a part of the password could be taken for ' +
        'the name of the server. In the user and the password, write %40 for @, %2F for /, %3F for ? ' +
        'and %23 for #',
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
  const { host, port } = client;
  if (!host.startsWith('/') && !(port >= 1 && port <= 65_535)) {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL has a port that is out of range. It has to be a number from 1 to 65535',
    );
  }
}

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
  const meaning = MEANINGS.get(error.message);
  return meaning === undefined ? error : new ProblemError('START-09', meaning);
}
