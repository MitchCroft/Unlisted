import type { PersonId } from '../ids.js';

/**
 * Which details of a person the letters in their folder have. A change of the details is saved in the
 * database at once, and only an `update_profile` job brings it into the folder. When that job fails, what
 * waits there still has the old details, while the consent already names the new ones.
 *
 * It says nothing about who may see or change a person. Methods throw only the errors of the database.
 */
export interface FolderDetails {
  /**
   * `Person.profileVersion` of the details that upstream took last. Undefined when nobody knows, and for
   * somebody who is not there. Compare it for the same number only: a higher one is not newer.
   */
  versionIn(personId: PersonId): Promise<number | undefined>;
  /**
   * Notes the version once upstream has said yes. Note `undefined` before upstream is asked, because a job
   * that is cut off may have written some of it, and whenever another copy of the folder or the database
   * is taken over. It does nothing for somebody who is not there any more.
   */
  noteVersion(personId: PersonId, version: number | undefined): Promise<void>;
}
