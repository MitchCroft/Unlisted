import { ProblemError, describeError, problemCodeOf } from '@unlisted/core';

/**
 * What the log says about an error that ends the server, or that is met while it ends. The words of an
 * error are only there if they are the app's own: any others could be of a library, and hold an address,
 * a path or a stored value. It takes anything that can be thrown, and never throws itself.
 */
export function whatWentWrong(error: unknown): Readonly<Record<string, string>> {
  try {
    if (error instanceof ProblemError) {
      return { ...error.origin, reason: error.message, problemCode: problemCodeOf(error) };
    }
  } catch {
    // Something that cannot even be asked, which a proxy can bring about.
  }
  return { ...describeError(error), problemCode: problemCodeOf(error) };
}

/**
 * The database layer marks what it writes for the operator, and that is repeated. Errors from the
 * system, a driver or a query can hold the address, a path or a stored value, so of those only
 * the class and the code are told.
 */
export function whyUnavailable(error: unknown): ProblemError {
  if (error instanceof ProblemError) {
    const message = `The database cannot be opened: ${error.message}`;
    return new ProblemError(error.problemCode, message, error.origin);
  }
  const origin = describeError(error);
  return new ProblemError(
    'START-09',
    `The database cannot be opened${inBrackets(origin.code)}. ` +
      'Check DATABASE_URL, and that the user the server runs as can reach and change the database.',
    origin,
  );
}

/** A code behind some words, if there is one. */
export const inBrackets = (code: string | undefined): string =>
  code === undefined ? '' : ` (${code})`;
