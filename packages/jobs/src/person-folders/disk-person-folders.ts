import type { KnownPeople, PersonFolders, PersonId } from '@unlisted/core';

export interface DiskPersonFoldersOptions {
  /** The setting `DATA_ROOT`. */
  readonly dataRoot: string;
  readonly people: KnownPeople;
  /** The user the app runs as, from `process.geteuid`. Windows has none, and there every method refuses. */
  readonly userId: number | undefined;
}

/** Not written yet: the tests come first. */
export class DiskPersonFolders implements PersonFolders {
  constructor(protected readonly options: DiskPersonFoldersOptions) {}

  setUp(): Promise<void> {
    return Promise.resolve();
  }
  create(_personId: PersonId): Promise<void> {
    return Promise.resolve();
  }
  open(personId: PersonId): Promise<string> {
    return Promise.resolve(personId);
  }
}
