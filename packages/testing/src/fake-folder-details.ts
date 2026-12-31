import type { FolderDetails, PersonId } from '@unlisted/core';

/**
 * Which details each folder has, in memory. It passes the same contract suite as the real databases
 * (`packages/db/src/people`), but knows nobody, so it also takes a version of somebody who is not there.
 */
export class FakeFolderDetails implements FolderDetails {
  /** Everything that was noted, in order. */
  readonly noted: { readonly personId: PersonId; readonly version: number | undefined }[] = [];

  versionIn(personId: PersonId): Promise<number | undefined> {
    return Promise.resolve(this.noted.findLast((each) => each.personId === personId)?.version);
  }

  noteVersion(personId: PersonId, version: number | undefined): Promise<void> {
    this.noted.push({ personId, version });
    return Promise.resolve();
  }
}
