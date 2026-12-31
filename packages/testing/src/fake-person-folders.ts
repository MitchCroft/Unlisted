import {
  PersonFolderError,
  type FolderStatus,
  type KnownPeople,
  type OpenFolderOptions,
  type PersonFolders,
  type PersonId,
} from '@unlisted/core';

/** What the database knows about people's folders, for tests without one. */
export class FakeKnownPeople implements KnownPeople {
  private readonly people = new Map<PersonId, 'never-made' | 'made'>();

  /** Adding a person again changes nothing: a folder that was recorded stays recorded. */
  add(...personIds: readonly PersonId[]): this {
    for (const personId of personIds) {
      if (!this.people.has(personId)) this.people.set(personId, 'never-made');
    }
    return this;
  }

  folderStatus(personId: PersonId): Promise<FolderStatus> {
    return Promise.resolve(this.people.get(personId) ?? 'unknown-person');
  }

  recordFolder(personId: PersonId): Promise<void> {
    if (!this.people.has(personId)) return Promise.reject(new Error('No such person'));
    this.people.set(personId, 'made');
    return Promise.resolve();
  }

  hasAnyFolder(): Promise<boolean> {
    return Promise.resolve([...this.people.values()].includes('made'));
  }
}

interface Place {
  isSetUp: boolean;
  /** The record of letters in each folder. A new folder has none. */
  readonly folders: Map<PersonId, string | undefined>;
}

/**
 * Person folders without a disk: the paths lead nowhere. It refuses what the real ones in
 * packages/jobs refuse, and one contract suite there checks both. Like a real server, it has a mount
 * point below the disk that keeps what is made while the disk is not mounted. It has no owners,
 * permissions or limits, so it never refuses a folder as `unsafe` or because of the `disk`.
 */
export class FakePersonFolders implements PersonFolders {
  /** Set to false for a disk that is not mounted. */
  mounted = true;
  private readonly disk: Place = { isSetUp: false, folders: new Map() };
  private readonly mountPoint: Place = { isSetUp: false, folders: new Map() };
  private readonly made = new Set<PersonId>();

  constructor(private readonly people: KnownPeople) {}

  /** The person's folder is gone, for example because a restore left it out. */
  lose(personId: PersonId): void {
    this.place.folders.delete(personId);
  }

  /** Puts a record of letters into the person's folder, as a job does. */
  writeLetters(personId: PersonId, letters: string): void {
    if (!this.place.folders.has(personId)) throw new Error('There is no such folder');
    this.place.folders.set(personId, letters);
  }

  readLetters(personId: PersonId): string | undefined {
    return this.place.folders.get(personId);
  }

  async setUp(): Promise<void> {
    if (this.place.isSetUp) return;
    if (await this.people.hasAnyFolder()) throw noData();
    this.place.isSetUp = true;
  }

  check(): Promise<void> {
    return this.place.isSetUp ? Promise.resolve() : Promise.reject(noData());
  }

  async create(personId: PersonId): Promise<void> {
    if ((await this.statusOf(personId)) === 'made') {
      throw new PersonFolderError('already-made', 'The person had a folder before', 'this-person');
    }
    if (!this.place.isSetUp) throw noData();
    if (!this.place.folders.has(personId)) this.place.folders.set(personId, undefined);
    await this.people.recordFolder(personId);
  }

  async open(personId: PersonId, { again = false }: OpenFolderOptions = {}): Promise<string> {
    const isKnown = again && this.made.has(personId);
    if (!isKnown && (await this.statusOf(personId)) === 'never-made') {
      throw new PersonFolderError('never-made', 'The person has no folder yet', 'this-person');
    }
    if (!this.place.isSetUp) throw noData();
    if (!this.place.folders.has(personId)) {
      throw new PersonFolderError('missing', "The person's folder is gone", 'this-person');
    }
    return this.placeOf(personId);
  }

  placeOf(personId: PersonId): string {
    return `/no-such-disk/people/${personId}`;
  }

  private get place(): Place {
    return this.mounted ? this.disk : this.mountPoint;
  }

  private async statusOf(personId: PersonId): Promise<'never-made' | 'made'> {
    const status = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(personId)
      ? await this.people.folderStatus(personId)
      : 'unknown-person';
    if (status === 'made') this.made.add(personId);
    else this.made.delete(personId);
    if (status === 'unknown-person') {
      throw new PersonFolderError('unknown-person', 'There is no such person', 'this-person');
    }
    return status;
  }
}

function noData(): PersonFolderError {
  return new PersonFolderError('no-data', 'The data is not there', 'everybody');
}
