import { PersonFolderError, UpstreamError } from '@unlisted/core';

/** Such as `ENOENT`, `SQLITE_BUSY` or `23505`, which is how Postgres writes one. */
const CODE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;

/**
 * What the log may know about something that was thrown. A message can hold a path, an address or text
 * from a broker, so only the class and the code are used, and what two errors of the app itself say:
 *
 * - `PersonFolderError`: the two fixed words that say what is wrong with a person's folder.
 * - `UpstreamError`: its kind and its message, which by its contract holds nothing personal and none of
 *   upstream's words. The upstream adapter logs the same two under the same names, without a job id.
 *
 * Never throws itself.
 */
export function describeError(error: unknown): Readonly<Record<string, string>> {
  try {
    if (!(error instanceof Error)) return { error: typeof error };
    // From the class. The error's own `name` can be set to anything.
    const { constructor } = Object.getPrototypeOf(error) as { readonly constructor: () => void };
    const code: unknown = Reflect.get(error, 'code');
    return {
      error: constructor.name.slice(0, 64),
      ...(typeof code === 'string' && CODE.test(code) ? { code } : {}),
      ...(error instanceof PersonFolderError
        ? { problem: error.problem, affects: error.affects }
        : {}),
      ...(error instanceof UpstreamError ? { failure: error.problem, reason: error.message } : {}),
    };
  } catch {
    return { error: 'unknown' };
  }
}
