import type { PersonId } from '../ids.js';
import { PersonFolderError, type PersonFolders } from '../ports/person-folders.js';
import { problemCodeOf, type ProblemCode } from '../problems/problems.js';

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

/** What to look up when a folder could not be made or used. */
export function folderProblemCode(error: unknown): ProblemCode {
  if (!(error instanceof PersonFolderError)) return problemCodeOf(error);
  return error.problem === 'disk' ? 'DISK-01' : 'DISK-02';
}
