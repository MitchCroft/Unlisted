import { UnreadablePersonError, isSamePerson } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  FolderStatus,
  KnownPeople,
  ListedPeople,
  NewConsent,
  NewPerson,
  Person,
  PersonGrant,
  PersonId,
  PersonProfile,
  PersonRepository,
  PersonRight,
  PersonSettings,
  ProfileChange,
  ProfileSaved,
  Reach,
  RecordedConsent,
  TakenBack,
} from '@unlisted/core';

interface FakePerson {
  readonly owner: AccountId;
  readonly person: Omit<Person, 'consent'>;
  readonly consents: readonly RecordedConsent[];
  readonly hasFolder: boolean;
  readonly isDamaged?: boolean;
}

/**
 * In-memory people for tests, with what the database knows about their folders and about who may do what
 * with them, so that `People` and `AccessService` see the same people. It passes the same contract suites
 * as the real databases (`packages/db/src/people`), but does not check that an account exists: every one
 * counts as active until `setActive` says something else.
 */
export class FakePersonRepository implements PersonRepository, KnownPeople, AccessRepository {
  private readonly people = new Map<PersonId, FakePerson>();
  private readonly grants = new Map<string, PersonGrant>();
  private readonly notActive = new Set<AccountId>();

  grant(
    personId: PersonId,
    accountId: AccountId,
    right: PersonRight,
    permissions: readonly string[] = [],
  ): this {
    this.grants.set(`${personId}|${accountId}`, { right, permissions });
    return this;
  }

  revoke(personId: PersonId, accountId: AccountId): this {
    this.grants.delete(`${personId}|${accountId}`);
    return this;
  }

  /** An admin disables the account, or enables it again. */
  setActive(accountId: AccountId, isActive: boolean): this {
    if (isActive) this.notActive.delete(accountId);
    else this.notActive.add(accountId);
    return this;
  }

  /** A person from before the app kept details. `add` always has some. */
  addWithoutProfile(id: PersonId, owner: AccountId): this {
    this.people.set(id, {
      owner,
      person: {
        id,
        ...newSettings('Synthetic'),
        profile: undefined,
        profileVersion: 0,
        isSetUp: false,
        sendsByHand: false,
      },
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
    const person = structuredClone({
      id,
      ...settings,
      profile,
      profileVersion: 1,
      isSetUp: false,
      sendsByHand: false,
    });
    this.people.set(id, {
      owner,
      person,
      consents: withConsent([], consent, 1),
      hasFolder: false,
    });
    return Promise.resolve(id);
  }

  find(personId: PersonId): Promise<Person | undefined> {
    const known = this.people.get(personId);
    if (known === undefined) return Promise.resolve(undefined);
    if (known.isDamaged === true) return Promise.reject(damaged(personId));
    return Promise.resolve(structuredClone({ ...known.person, consent: thatCounts(known) }));
  }

  /** Everybody whose set-up is finished, in the order of their ids. */
  listSetUp(): readonly { readonly id: PersonId; readonly owner: AccountId }[] {
    return [...this.people]
      .flatMap(([id, { owner, person }]) => (person.isSetUp ? [{ id, owner }] : []))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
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
      const isSamePlace = person.profile?.place === profile.place;
      const { startingSet, workContacts } = isSamePlace ? person : newSettings(profile.name);
      return {
        ...known,
        person: {
          ...person,
          displayName: wasName ? profile.name : person.displayName,
          startingSet,
          workContacts,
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
          ...newSettings(profile.name),
          profile: structuredClone(profile),
          profileVersion,
          isSetUp: person.isSetUp,
          sendsByHand: person.sendsByHand,
        },
        consents: withConsent(consents, consent, profileVersion),
      };
    });
    return 'saved';
  }

  changeSettings(
    personId: PersonId,
    settings: Partial<PersonSettings>,
    basedOn?: number,
    countedFrom?: Reach,
  ): Promise<boolean> {
    const stored = this.people.get(personId)?.person;
    const isCounted =
      countedFrom === undefined ||
      (stored?.startingSet === countedFrom.startingSet &&
        stored.workContacts === countedFrom.workContacts);
    if (!isCounted) return Promise.resolve(false);
    return this.change(personId, basedOn, (known) => ({
      ...known,
      person: { ...known.person, ...settings },
    }));
  }

  putInPlace(personId: PersonId, basedOn: number, place: string): Promise<boolean> {
    return this.change(personId, basedOn, ({ person, ...known }) => ({
      ...known,
      person: { ...person, ...(person.profile && { profile: { ...person.profile, place } }) },
    }));
  }

  noteSetUpFinished(personId: PersonId): Promise<boolean> {
    return this.change(personId, undefined, (known) => ({
      ...known,
      person: { ...known.person, isSetUp: true },
    }));
  }

  rememberByHand(personId: PersonId, sendsByHand: boolean): Promise<boolean> {
    if (this.people.get(personId)?.person.sendsByHand === sendsByHand)
      return Promise.resolve(false);
    return this.change(personId, undefined, (known) => ({
      ...known,
      person: { ...known.person, sendsByHand },
    }));
  }

  addConsent(personId: PersonId, basedOn: number, consent: NewConsent): Promise<boolean> {
    if (basedOn === 0) return Promise.resolve(false);
    return this.change(personId, basedOn, (known) => ({
      ...known,
      consents: withConsent(known.consents, consent, basedOn),
    }));
  }

  takeBackConsent(personId: PersonId, takenBack: TakenBack): Promise<boolean> {
    const known = this.people.get(personId);
    if (known?.isDamaged === true) return Promise.reject(damaged(personId));
    if (known === undefined || thatCounts(known) === undefined) return Promise.resolve(false);
    return this.change(personId, undefined, ({ person, consents, ...known }) => ({
      ...known,
      person: { ...person, profileVersion: person.profileVersion + 1 },
      consents: consents.map((consent, index) =>
        index === consents.length - 1 ? { ...consent, takenBack: { ...takenBack } } : consent,
      ),
    }));
  }

  listConsents(personId: PersonId): Promise<readonly RecordedConsent[]> {
    return Promise.resolve(structuredClone(this.people.get(personId)?.consents ?? []));
  }

  listWithoutFolder(): Promise<readonly PersonId[]> {
    return Promise.resolve(this.idsWhere(({ hasFolder }) => !hasFolder));
  }

  listWithFolder(): ReturnType<PersonRepository['listWithFolder']> {
    return Promise.resolve(
      this.idsWhere(({ hasFolder }) => hasFolder).map((id) => ({
        id,
        displayName: this.people.get(id)?.person.displayName,
      })),
    );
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

  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonGrant | undefined> {
    return Promise.resolve(this.grants.get(`${personId}|${accountId}`));
  }

  isActive(accountId: AccountId): Promise<boolean> {
    return Promise.resolve(!this.notActive.has(accountId));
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

/** Those of a person for whom nobody chose anything. */
const newSettings = (displayName: string): PersonSettings => ({
  displayName,
  startingSet: 'people-search',
  workContacts: false,
  reviewMode: 'every_batch',
});

const damaged = (personId: PersonId): UnreadablePersonError =>
  new UnreadablePersonError(personId, 'person.other_emails');

const withConsent = (
  consents: readonly RecordedConsent[],
  added: NewConsent | undefined,
  profileVersion: number,
): readonly RecordedConsent[] =>
  added === undefined
    ? consents
    : [...consents, { ...structuredClone(added), profileVersion, takenBack: undefined }];

function thatCounts({ person, consents }: FakePerson): Person['consent'] {
  const last = consents.at(-1);
  if (last?.profileVersion !== person.profileVersion) return undefined;
  const { takenBack, ...consent } = last;
  return takenBack === undefined ? consent : undefined;
}
