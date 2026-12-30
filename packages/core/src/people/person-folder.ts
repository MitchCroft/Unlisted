import type { PersonId } from '../ids.js';
import { PersonFolderError, type PersonFolders } from '../ports/person-folders.js';
import { UpstreamError } from '../ports/upstream.js';

/**
 * Makes the folder of a person who may be new. One who had a folder before is left alone, also when it
 * is gone: only a restore can bring that back.
 */
export async function makeFolderOnce(folders: PersonFolders, personId: PersonId): Promise<boolean> {
  try {
    await folders.create(personId);
    return true;
  } catch (error) {
    if (error instanceof PersonFolderError && error.problem === 'already-made') return false;
    throw error;
  }
}

/**
 * What the log may know about something that was thrown: its class, its code, and what is wrong with the
 * folder or with upstream. Never its message, which can hold a path or a stored value. Only that of an
 * `UpstreamError` holds none by its contract. Never throws itself.
 */
export function describeError(error: unknown): Readonly<Record<string, string>> {
  try {
    if (!(error instanceof Error)) return { error: typeof error };
    // From the class. The error's own `name` can be set to anything.
    const { constructor } = Object.getPrototypeOf(error) as { readonly constructor: () => void };
    const code: unknown = Reflect.get(error, 'code');
    const isCode = typeof code === 'string' && /^[A-Z0-9][A-Z0-9_]{0,63}$/.test(code);
    return {
      error: constructor.name.slice(0, 64),
      ...(isCode ? { code } : {}),
      ...(error instanceof PersonFolderError
        ? { problem: error.problem, affects: error.affects }
        : {}),
      ...(error instanceof UpstreamError ? { failure: error.problem, reason: error.message } : {}),
    };
  } catch {
    return { error: 'unknown' };
  }
}
