import { ProblemError, describeError } from '@unlisted/core';
import pg from 'pg';
import { isConnectionTimeout } from './postgres-errors.js';

/**
 * Refuses an address that the driver cannot use. The driver reads it only when it connects, and what
 * it throws then can hold the whole address, with the password.
 */
export function checkAddress(connectionString: string): void {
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
  if (isConnectionTimeout(error)) return new ProblemError('START-09', error.message);
  const meaning = MEANINGS.get(error.message);
  if (meaning !== undefined) return new ProblemError('START-09', meaning);
  const origin = describeError(error);
  if (origin.code === 'ERR_SOCKET_BAD_PORT') {
    return new ProblemError(
      'START-15',
      `DATABASE_URL has a port that is out of range (${origin.code})`,
      origin,
    );
  }
  return error;
}
