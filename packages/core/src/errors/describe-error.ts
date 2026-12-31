import { DatabaseError } from '../ports/database-error.js';
import { PersonFolderError } from '../ports/person-folders.js';
import { UpstreamError } from '../ports/upstream.js';
import { problemCodeOf } from '../problems/problems.js';
import { UpstreamNotCalledError } from '../record-check/run-records.js';

/** What the log may know about something that was thrown. */
export type ErrorFields = Readonly<Record<string, string>> & {
  /** The class of an error, or the type of anything else. */
  readonly error: string;
  readonly code?: string;
  /** Where in the database the value is that could not be read or written: `person.other_emails`. */
  readonly column?: string;
};

/**
 * What the log may know about something that was thrown. The message of an error can hold SQL, a stored
 * value, a path, an address or text from a broker, so only its class and its code are used, and what
 * four errors of the app itself say:
 *
 * - `DatabaseError`: the table and the column of the value that is at fault.
 * - `PersonFolderError`: the two fixed words that say what is wrong with a person's folder.
 * - `UpstreamError`: its kind, its message, which by its contract holds nothing personal and none of
 *   upstream's words, and its code if it has one of its own.
 * - `UpstreamNotCalledError`: its message, which is fixed.
 *
 * It takes anything that can be thrown, and never throws itself.
 */
export function describeError(error: unknown): ErrorFields {
  if (!isA(error, Error)) return { error: typeof error };
  const chain = withCauses(error);
  const code = firstOf(chain, codeOf);
  const column = firstOf(chain, (one) => (isA(one, DatabaseError) ? one.place : undefined));
  return {
    error: classOf(error),
    ...(code === undefined ? {} : { code }),
    ...(column === undefined ? {} : { column }),
    ...(isA(error, PersonFolderError) ? { problem: error.problem, affects: error.affects } : {}),
    ...(isA(error, UpstreamError) ? aboutUpstream(error) : {}),
    ...(isA(error, UpstreamNotCalledError) ? { reason: error.message } : {}),
  };
}

function aboutUpstream(error: UpstreamError): Readonly<Record<string, string>> {
  const problemCode = problemCodeOf(error);
  return {
    failure: error.problem,
    reason: error.message,
    ...(problemCode === 'APP-01' ? {} : { problemCode }),
  };
}

/** Drizzle wraps the driver's error, and others do the same, so what is of use can be further down. */
function withCauses(error: Error): readonly Error[] {
  const chain = [error];
  for (let cause = property(error, 'cause'); isA(cause, Error); cause = property(cause, 'cause')) {
    if (chain.length === 5) break;
    chain.push(cause);
  }
  return chain;
}

function firstOf(
  chain: readonly Error[],
  read: (error: Error) => string | undefined,
): string | undefined {
  for (const error of chain) {
    const found = read(error);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Real names and codes are shorter. Anything longer would only fill the log. */
const LONGEST_NAME = 64;

/** Comes from the class itself. What is set on the error, such as `name`, can be anything. */
function classOf(error: Error): string {
  let prototype: unknown;
  try {
    prototype = Object.getPrototypeOf(error);
  } catch {
    return 'Error';
  }
  const type = property(prototype, 'constructor');
  const name = typeof type === 'function' ? property(type, 'name') : undefined;
  return typeof name === 'string' ? name.slice(0, LONGEST_NAME) : 'Error';
}

/** Such as `ENOENT`, `FST_ERR_VALIDATION` or `23505`, which is how Postgres writes one. */
const CODE = /^(?:[A-Z][A-Z0-9_]*|[0-9A-Z]{5})$/;

function codeOf(error: Error): string | undefined {
  const code = property(error, 'code');
  return typeof code === 'string' && code.length <= LONGEST_NAME && CODE.test(code)
    ? code
    : undefined;
}

/** False if it cannot even be asked, which a proxy can bring about. */
function isA<Class extends Error>(
  value: unknown,
  type: abstract new (...args: never[]) => Class,
): value is Class {
  try {
    return value instanceof type;
  } catch {
    return false;
  }
}

/** Undefined too if reading it throws, so that an odd error is still logged. */
function property(value: unknown, name: string): unknown {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null)
    return undefined;
  try {
    return Reflect.get(value, name) as unknown;
  } catch {
    return undefined;
  }
}
