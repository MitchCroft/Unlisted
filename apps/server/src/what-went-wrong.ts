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
