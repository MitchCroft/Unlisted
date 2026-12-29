import { PersonFolderError } from '@unlisted/core';

/** Such as `ENOENT`, `SQLITE_BUSY` or `23505`, which is how Postgres writes one. */
const CODE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;

/**
 * What the log may know about something that was thrown. A message can hold a path, an address or text
 * from a broker, so only the class and the code are used, and the two fixed words that say what is
 * wrong with a person's folder. Never throws itself.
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
    };
  } catch {
    return { error: 'unknown' };
  }
}
