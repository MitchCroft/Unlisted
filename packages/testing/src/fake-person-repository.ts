import { UnreadablePersonError, isSamePerson } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  Consent,
  FolderStatus,
  KnownPeople,
  ListedPeople,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonRepository,
  PersonRight,
  PersonSettings,
  ProfileChange,
  ProfileSaved,
} from '@unlisted/core';

interface FakePerson {
  readonly owner: AccountId;
  readonly person: Omit<Person, 'consent'>;
  readonly consents: readonly Consent[];
  readonly hasFolder: boolean;
  readonly isDamaged?: boolean;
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

  /** From now on the record cannot be read, until `replaceUnreadable` enters the person anew. */
  makeUnreadable(personId: PersonId): this {
    const known = this.people.get(personId);
    if (known !== undefined) this.people.set(personId, { ...known, isDamaged: true });
    return this;
  }

  add({ id, owner, profile, consent, ...settings }: NewPerson): Promise<PersonId> {
    if (this.people.has(id)) return Promise.reject(new Error('This id is already taken'));
    const same = this.sameAs(id, profile, owner);
    if (same !== undefined) return Promise.resolve(same);
    const person = structuredClone({ id, ...settings, profile, profileVersion: 1 });
    const consents =
      consent === undefined ? [] : [{ ...structuredClone(consent), profileVersion: 1 }];
    this.people.set(id, { owner, person, consents, hasFolder: false });
    return Promise.resolve(id);
  }

  find(personId: PersonId): Promise<Person | undefined> {
    const known = this.people.get(personId);
    if (known === undefined) return Promise.resolve(undefined);
    if (known.isDamaged === true) {
      return Promise.reject(new UnreadablePersonError(personId, 'person.other_emails'));
    }
    const last = known.consents.at(-1);
    const consent = last?.profileVersion === known.person.profileVersion ? last : undefined;
    return Promise.resolve(structuredClone({ ...known.person, consent }));
  }

  listFor(accountId: AccountId): Promise<ListedPeople> {
    const ids = this.idsWhere(
      ({ owner }, id) => owner === accountId || this.grants.has(`${id}|${accountId}`),
    );
    return Promise.resolve({ ids, leftOut: [] });
  }

  async changeProfile(
    personId: PersonId,
    basedOn: number,
    { profile, consent, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    const same = this.sameAs(personId, profile, owner);
    if (same !== undefined) return { sameAs: same };
    const isSaved = await this.change(personId, basedOn, ({ person, consents, ...known }) => {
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
        consents: withConsent(consents, consent, profileVersion),
      };
    });
    return isSaved ? 'saved' : 'not-current';
  }

  async replaceUnreadable(
    personId: PersonId,
    { profile, consent, owner }: ProfileChange,
  ): Promise<ProfileSaved> {
    const same = this.sameAs(personId, profile, owner);
    if (same !== undefined) return { sameAs: same };
    if (this.people.get(personId)?.isDamaged !== true) return 'not-current';
    await this.change(personId, undefined, ({ person, consents, ...known }) => {
      const profileVersion = person.profileVersion + 1;
      return {
        ...known,
        isDamaged: false,
        person: {
          id: person.id,
          displayName: profile.name,
          startingSet: 'people-search',
          reviewMode: 'every_batch',
          profile: structuredClone(profile),
          profileVersion,
        },
        consents: withConsent(consents, consent, profileVersion),
      };
    });
    return 'saved';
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

  /** Another person of this account whom these details make the same as this one. */
  private sameAs(
    personId: PersonId,
    profile: PersonProfile,
    owner: AccountId | undefined,
  ): PersonId | undefined {
    if (owner === undefined) return undefined;
    const same = this.idsWhere(
      ({ owner: other, person }) =>
        other === owner && person.profile !== undefined && isSamePerson(person.profile, profile),
    );
    return same.includes(personId) ? undefined : same[0];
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

const withConsent = (
  consents: readonly Consent[],
  added: NewConsent | undefined,
  profileVersion: number,
): readonly Consent[] =>
  added === undefined ? consents : [...consents, { ...structuredClone(added), profileVersion }];
