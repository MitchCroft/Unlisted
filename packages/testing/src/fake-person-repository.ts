import { isSamePerson } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  Consent,
  FolderStatus,
  KnownPeople,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonRepository,
  PersonRight,
  PersonSettings,
} from '@unlisted/core';

interface FakePerson {
  readonly owner: AccountId;
  readonly person: Omit<Person, 'consent'>;
  readonly consents: readonly Consent[];
  readonly hasFolder: boolean;
}

/**
 * In-memory people for tests, with what the database knows about their folders and about who may do what
 * with them, so that `People` and `AccessService` see the same people. It passes the same contract suites
 * as the real databases (`packages/db/src/people`), but does not check that an account exists.
 */
export class FakePersonRepository implements PersonRepository, KnownPeople, AccessRepository {
  private readonly people = new Map<PersonId, FakePerson>();
  private readonly grants = new Map<string, PersonRight>();

  grant(personId: PersonId, accountId: AccountId, right: PersonRight): this {
    this.grants.set(`${personId}|${accountId}`, right);
    return this;
  }

  /** A person from before the app kept details. `add` always has some. */
  addWithoutProfile(id: PersonId, owner: AccountId): this {
    const settings = { startingSet: 'people-search', reviewMode: 'every_batch' } as const;
    const person = { id, displayName: 'Synthetic', ...settings };
    this.people.set(id, {
      owner,
      person: { ...person, profile: undefined, profileVersion: 0 },
      consents: [],
      hasFolder: false,
    });
    return this;
  }

  add({ id, owner, profile, consent, ...settings }: NewPerson): Promise<PersonId> {
    if (this.people.has(id)) return Promise.reject(new Error('This id is already taken'));
    for (const [otherId, other] of this.people) {
      const same =
        other.person.profile !== undefined && isSamePerson(other.person.profile, profile);
      if (same && other.owner === owner) return Promise.resolve(otherId);
    }
    const person = structuredClone({ id, ...settings, profile, profileVersion: 1 });
    const consents =
      consent === undefined ? [] : [{ ...structuredClone(consent), profileVersion: 1 }];
    this.people.set(id, { owner, person, consents, hasFolder: false });
    return Promise.resolve(id);
  }

  find(personId: PersonId): Promise<Person | undefined> {
    const known = this.people.get(personId);
    if (known === undefined) return Promise.resolve(undefined);
    const last = known.consents.at(-1);
    const consent = last?.profileVersion === known.person.profileVersion ? last : undefined;
    return Promise.resolve(structuredClone({ ...known.person, consent }));
  }

  listFor(accountId: AccountId): Promise<readonly PersonId[]> {
    return Promise.resolve(
      this.idsWhere(
        ({ owner }, id) => owner === accountId || this.grants.has(`${id}|${accountId}`),
      ),
    );
  }

  changeProfile(
    personId: PersonId,
    basedOn: number,
    profile: PersonProfile,
    consent: NewConsent | undefined,
  ): Promise<boolean> {
    return this.change(personId, basedOn, ({ person, consents, ...known }) => {
      const wasName = person.displayName === person.profile?.name;
      const profileVersion = basedOn + 1;
      return {
        ...known,
        person: {
          ...person,
          displayName: wasName ? profile.name : person.displayName,
          profile: structuredClone(profile),
          profileVersion,
        },
        consents:
          consent === undefined
            ? consents
            : [...consents, { ...structuredClone(consent), profileVersion }],
      };
    });
  }

  changeSettings(personId: PersonId, settings: Partial<PersonSettings>): Promise<boolean> {
    return this.change(personId, undefined, (known) => ({
      ...known,
      person: { ...known.person, ...settings },
    }));
  }

  addConsent(personId: PersonId, basedOn: number, consent: NewConsent): Promise<boolean> {
    if (basedOn === 0) return Promise.resolve(false);
    return this.change(personId, basedOn, (known) => ({
      ...known,
      consents: [...known.consents, { ...structuredClone(consent), profileVersion: basedOn }],
    }));
  }

  listConsents(personId: PersonId): Promise<readonly Consent[]> {
    return Promise.resolve(structuredClone(this.people.get(personId)?.consents ?? []));
  }

  listWithoutFolder(): Promise<readonly PersonId[]> {
    return Promise.resolve(this.idsWhere(({ hasFolder }) => !hasFolder));
  }

  removeWithoutFolder(personId: PersonId): Promise<boolean> {
    if (this.people.get(personId)?.hasFolder === true) return Promise.resolve(false);
    this.people.delete(personId);
    return Promise.resolve(true);
  }

  folderStatus(personId: PersonId): Promise<FolderStatus> {
    const known = this.people.get(personId);
    if (known === undefined) return Promise.resolve('unknown-person');
    return Promise.resolve(known.hasFolder ? 'made' : 'never-made');
  }

  async recordFolder(personId: PersonId): Promise<void> {
    const isKnown = await this.change(personId, undefined, (known) => ({
      ...known,
      hasFolder: true,
    }));
    if (!isKnown) throw new Error('No such person');
  }

  hasAnyFolder(): Promise<boolean> {
    return Promise.resolve([...this.people.values()].some(({ hasFolder }) => hasFolder));
  }

  findOwner(personId: PersonId): Promise<AccountId | undefined> {
    return Promise.resolve(this.people.get(personId)?.owner);
  }

  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonRight | undefined> {
    return Promise.resolve(this.grants.get(`${personId}|${accountId}`));
  }

  private idsWhere(matches: (known: FakePerson, id: PersonId) => boolean): readonly PersonId[] {
    return [...this.people].flatMap(([id, known]) => (matches(known, id) ? [id] : [])).sort();
  }

  private change(
    personId: PersonId,
    basedOn: number | undefined,
    changed: (known: FakePerson) => FakePerson,
  ): Promise<boolean> {
    const known = this.people.get(personId);
    const isCurrent = basedOn === undefined || known?.person.profileVersion === basedOn;
    if (known === undefined || !isCurrent) return Promise.resolve(false);
    this.people.set(personId, changed(known));
    return Promise.resolve(true);
  }
}
