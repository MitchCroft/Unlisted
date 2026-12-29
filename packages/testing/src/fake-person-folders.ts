import {
  PersonFolderError,
  type KnownPeople,
  type PersonFolders,
  type PersonId,
} from '@unlisted/core';

/** Who the database knows, for tests without one. */
export class FakeKnownPeople implements KnownPeople {
  private readonly ids = new Set<PersonId>();

  add(...personIds: readonly PersonId[]): this {
    for (const personId of personIds) this.ids.add(personId);
    return this;
  }

  includes(personId: PersonId): Promise<boolean> {
    return Promise.resolve(this.ids.has(personId));
  }

  isEmpty(): Promise<boolean> {
    return Promise.resolve(this.ids.size === 0);
  }
}

/**
 * Person folders without a disk: the paths lead nowhere. It refuses what the real ones in
 * packages/jobs refuse, and one contract suite there checks both. It has no owners or permissions, so
 * it never finds a folder unsafe.
 */
export class FakePersonFolders implements PersonFolders {
  /** Set to false for a disk that is not mounted. */
  mounted = true;
  private isSetUp = false;
  private readonly made = new Set<PersonId>();

  constructor(private readonly people: KnownPeople) {}

  /** The person's folder is gone, for example because a restore left it out. */
  lose(personId: PersonId): void {
    this.made.delete(personId);
  }

  async setUp(): Promise<void> {
    if (this.mounted && this.isSetUp) return;
    if (!this.mounted || !(await this.people.isEmpty())) {
      throw new PersonFolderError('no-data', 'The data is not there');
    }
    this.isSetUp = true;
  }

  async create(personId: PersonId): Promise<void> {
    await this.check(personId);
    if (this.made.has(personId)) {
      throw new PersonFolderError('already-there', 'The person has a folder already');
    }
    this.made.add(personId);
  }

  async open(personId: PersonId): Promise<string> {
    await this.check(personId);
    if (!this.made.has(personId)) {
      throw new PersonFolderError('missing', "The person's folder is not there");
    }
    return `/no-such-disk/people/${personId}`;
  }

  private async check(personId: PersonId): Promise<void> {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(personId)) {
      throw new PersonFolderError('unknown-person', 'This is not the id of a person');
    }
    if (!(await this.people.includes(personId))) {
      throw new PersonFolderError('unknown-person', 'The database does not know this person');
    }
    if (!this.mounted || !this.isSetUp) {
      throw new PersonFolderError('no-data', 'The data is not there');
    }
  }
}
