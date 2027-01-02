import { UnreadablePersonError, asAccountId, asPersonId, isSamePerson } from '@unlisted/core';
import type {
  AccountId,
  Consent,
  ListedPeople,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonRight,
  PersonSettings,
  RecordedConsent,
  TakenBack,
} from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type PersonRow = typeof schema.person.$inferSelect;
type ConsentRow = typeof schema.consent.$inferSelect;
type TakenBackRow = typeof schema.consentTakenBack.$inferSelect;
/** What `toPerson` needs. Damage in any other column does not matter to it, so none is read. */
type ReadRow = Pick<
  PersonRow,
  | 'id'
  | 'displayName'
  | 'fullName'
  | 'email'
  | 'otherEmails'
  | 'replyOnly'
  | 'city'
  | 'region'
  | 'country'
  | 'jurisdiction'
  | 'profileVersion'
  | 'startingSet'
  | 'workContacts'
  | 'status'
  | 'sendsByHand'
>;

/**
 * Consents are numbered from 1, and so are the versions of the details. Nobody ever gets this far, and
 * both databases can still store and count it. Any other value is damage.
 */
const TOO_HIGH = 2_000_000_000;
const isCount = (stored: unknown): stored is number =>
  Number.isInteger(stored) && (stored as number) >= 0 && (stored as number) < TOO_HIGH;

/**
 * The number or version after those that are stored, which can be anything: one above the highest. Where
 * damage leaves no room above that one, it is the next lower number that is free, so there always is one.
 * Of two consents to the same details, the earlier one can then be the last.
 *
 * For a new version give all that anything was ever stored for. Then no earlier consent counts for the new
 * details, whatever the version of the person has become, and the folder never seems to have them already.
 * Whatever else comes to keep a version has to be among them.
 */
export function nextAfter(stored: readonly unknown[]): number {
  const taken = new Set(stored);
  return Math.max(
    ...[0, ...stored.filter(isCount)]
      .map((number) => number + 1)
      .filter((number) => number < TOO_HIGH && !taken.has(number)),
  );
}

/**
 * The number of the last consent to the details as they are now, or to later ones. It counts only in the
 * first case: in the second, the version of the person went back, and these are not the details that an
 * earlier consent was for. One to earlier details cannot get in the way, whatever its number has become.
 * SQLite sorts text and bytes above every number, so a damaged one to these details is found, and
 * `toPerson` can say so.
 */
export const lastConsent = sql<number>`(
  select max(number) from consent as given where given.person_id = person.id and (
    given.profile_version = person.profile_version
    or (given.profile_version > person.profile_version and given.number < ${TOO_HIGH})
  )
)`;

/** Counting never gets here. After a damaged number above it, the next one can be a lower one again. */
const ONLY_BY_DAMAGE = TOO_HIGH / 2;

/**
 * Whether that consent was taken back, or a later one: whoever takes one back ends all that came before
 * it. The version of the person is another one since then, so in a healthy database it never is. A
 * number that counting cannot reach, or that is not whole, says nothing about what came later, and would
 * stop every new consent: `nextAfter` does not go above it.
 */
export const isTakenBack = sql<unknown>`exists (
  select 1 from consent_taken_back as ended
  where ended.person_id = person.id and (
    ended.number = ${lastConsent}
    or (ended.number > ${lastConsent} and ended.number < ${ONLY_BY_DAMAGE}
      and ended.number = cast(ended.number as integer))
  )
)`;

/** As they are stored, whatever that is. `right` is empty when the account was given none. */
interface ListedRow {
  readonly id: unknown;
  readonly owner: unknown;
  readonly right: unknown;
}

const RIGHTS: Readonly<Record<PersonRight, true>> = { view: true, manage: true };

/** Leaves out whom the access check cannot read, or not judge, so that it fails for nobody else. */
export function toListed(rows: readonly ListedRow[], accountId: AccountId): ListedPeople {
  const ids: PersonId[] = [];
  const leftOut: string[] = [];
  for (const { id, owner, right } of rows) {
    if (typeof id !== 'string') leftOut.push('person.id');
    else if (typeof owner !== 'string') leftOut.push('person.owner_account_id');
    else if (right !== null && !isRight(right, owner === accountId)) {
      leftOut.push('person_access.rights');
    } else ids.push(asPersonId(id));
  }
  return { ids, leftOut };
}

/** The owner may do everything, whatever right they were given besides, as long as it can be read. */
const isRight = (right: unknown, isOwner: boolean): boolean =>
  typeof right === 'string' && (isOwner || Object.hasOwn(RIGHTS, right));

/** What letters state, all of it, so that nothing of an earlier profile stays. */
function profileColumns(profile: PersonProfile): {
  fullName: string;
  email: string;
  otherEmails: readonly string[];
  replyOnly: boolean;
  city: string | null;
  region: string | null;
  country: string | null;
  jurisdiction: string;
} {
  return {
    fullName: profile.name,
    email: profile.email,
    otherEmails: profile.otherEmails ?? [],
    replyOnly: profile.replyOnly ?? false,
    city: profile.city ?? null,
    region: profile.region ?? null,
    country: profile.country ?? null,
    jurisdiction: profile.place,
  };
}

/** The first version of the details. Version 0 has none. */
const FIRST = 1;

/**
 * `person.status` of somebody whose set-up is finished. Before that it is `active`, as it always was. Any
 * other word says nothing about it, so then the set-up is asked for again, and nothing is lost by that.
 */
export const SET_UP = 'set-up';

type ProfileColumns = ReturnType<typeof profileColumns>;

export function addedPerson(person: NewPerson): ProfileColumns & {
  id: PersonId;
  ownerAccountId: string;
  displayName: string;
  startingSet: PersonSettings['startingSet'];
  workContacts: boolean;
  reviewMode: string;
  status: string;
  profileVersion: number;
} {
  return {
    id: person.id,
    ownerAccountId: person.owner,
    displayName: person.displayName,
    ...profileColumns(person.profile),
    profileVersion: FIRST,
    startingSet: person.startingSet,
    workContacts: person.workContacts,
    reviewMode: person.reviewMode,
    status: 'active',
  };
}

export function changedProfile(
  profileVersion: number,
  profile: PersonProfile,
): ProfileColumns & {
  displayName: SQL;
  startingSet: SQL;
  workContacts: SQL;
  profileVersion: number;
} {
  // The columns in these have their old values. A person without details, who has the version 0, can have
  // a place all the same, but nobody was told a number of companies for it.
  const isSamePlace = sql`profile_version > 0 and jurisdiction = ${profile.place}`;
  return {
    displayName: sql`case when display_name = full_name then ${profile.name} else display_name end`,
    startingSet: sql`case when ${isSamePlace} then starting_set else 'people-search' end`,
    workContacts: sql`case when ${isSamePlace} then work_contacts else false end`,
    ...profileColumns(profile),
    profileVersion,
  };
}

/**
 * Writes every column that `toPerson` reads, because any of them may be the damaged one. Only the status
 * stays, because it can be read whatever it is.
 */
export function replacedPerson(
  profileVersion: number,
  profile: PersonProfile,
): ProfileColumns &
  Pick<
    PersonRow,
    'displayName' | 'startingSet' | 'workContacts' | 'reviewMode' | 'profileVersion'
  > {
  return {
    displayName: profile.name,
    ...profileColumns(profile),
    startingSet: 'people-search',
    workContacts: false,
    reviewMode: 'every_batch',
    profileVersion,
  };
}

/** Names each column, so that nothing else can come in with the settings. Never empty. */
export function changedSettings({
  displayName,
  startingSet,
  workContacts,
  reviewMode,
}: Partial<PersonSettings>): {
  displayName: string | SQL;
  startingSet?: PersonSettings['startingSet'];
  workContacts?: boolean;
  reviewMode?: string;
} {
  return {
    displayName: displayName ?? sql`display_name`,
    ...(startingSet === undefined ? {} : { startingSet }),
    ...(workContacts === undefined ? {} : { workContacts }),
    ...(reviewMode === undefined ? {} : { reviewMode }),
  };
}

export function addedConsent(
  personId: PersonId,
  number: number,
  profileVersion: number,
  { givenBy, givenAt, givenFor, wording }: NewConsent,
): ConsentRow {
  return { personId, number, profileVersion, givenBy, givenAt, givenFor, wording };
}

export function addedTakenBack(
  personId: PersonId,
  number: number,
  { by, at }: TakenBack,
): TakenBackRow {
  return { personId, number, takenBackBy: by, takenBackAt: at };
}

/**
 * Another person of the account whom these details make the same as the one with `personId`. Nobody, if
 * they are the same already. All comes as it is stored: somebody with a damaged name cannot be compared,
 * and nobody can open somebody with a damaged id. They must not get in the way of the others.
 */
export function sameAsAnother(
  own: readonly { readonly id: unknown; readonly fullName: unknown; readonly email: unknown }[],
  personId: PersonId,
  profile: PersonProfile,
): PersonId | undefined {
  const same = own.flatMap(({ id, fullName: name, email }) =>
    typeof id === 'string' &&
    typeof name === 'string' &&
    typeof email === 'string' &&
    isSamePerson({ name, email }, profile)
      ? [asPersonId(id)]
      : [],
  );
  return same.includes(personId) ? undefined : same[0];
}

/** A person as both databases find one, with the consent to the details as they are now. */
interface FoundRow {
  readonly person: ReadRow;
  readonly consent: ConsentRow | null;
  /** What `isTakenBack` says: SQLite has numbers for yes and no. */
  readonly isTakenBack: unknown;
}

/** The number of the consent that counts, if any does. */
export const numberThatCounts = (found: FoundRow): number | undefined =>
  toPerson(found).consent === undefined ? undefined : found.consent?.number;

export function toPerson({ person: row, consent, isTakenBack }: FoundRow): Person {
  const profile = toProfile(row);
  // Version 0 has no details, and nobody could agree to it.
  if (!isCount(row.profileVersion) || (profile !== undefined && row.profileVersion < FIRST)) {
    throw new UnreadablePersonError(asPersonId(row.id), 'person.profile_version');
  }
  if (consent !== null && !isCount(consent.number)) {
    throw new UnreadablePersonError(asPersonId(row.id), 'consent.number');
  }
  // Either the version went back, or a number of a consent is wrong. Nobody can tell which.
  if (consent !== null && isTakenBack !== false && isTakenBack !== 0) {
    throw new UnreadablePersonError(asPersonId(row.id), 'person.profile_version');
  }
  return {
    id: asPersonId(row.id),
    displayName: row.displayName,
    // Of anything that this version of the app does not know, the choice that sends least.
    startingSet: row.startingSet === 'all' ? 'all' : 'people-search',
    workContacts: row.workContacts,
    reviewMode: 'every_batch',
    profile,
    profileVersion: row.profileVersion,
    consent: profile === undefined || consent === null ? undefined : toConsent(consent),
    isSetUp: row.status === SET_UP,
    sendsByHand: row.sendsByHand,
  };
}

function toProfile(row: ReadRow): PersonProfile | undefined {
  const { fullName, email, otherEmails, city, region, country, jurisdiction } = row;
  if (fullName === null || email === null || jurisdiction === null) return undefined;
  // Both databases take any JSON here.
  if (!isListOfTexts(otherEmails)) {
    throw new UnreadablePersonError(asPersonId(row.id), 'person.other_emails');
  }
  return {
    name: fullName,
    email,
    ...(otherEmails.length === 0 ? {} : { otherEmails }),
    ...(row.replyOnly ? { replyOnly: true } : {}),
    ...(city === null ? {} : { city }),
    ...(region === null ? {} : { region }),
    ...(country === null ? {} : { country }),
    place: jurisdiction,
  };
}

const isListOfTexts = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Fails for a record that a consent was taken back when there is no such consent. */
export function toRecorded(
  personId: PersonId,
  rows: readonly { readonly consent: ConsentRow | null; readonly takenBack: TakenBackRow | null }[],
): readonly RecordedConsent[] {
  return rows.map(({ consent, takenBack }) => {
    if (consent === null) throw new UnreadablePersonError(personId, 'consent_taken_back.number');
    return {
      ...toConsent(consent),
      takenBack:
        takenBack === null
          ? undefined
          : { by: asAccountId(takenBack.takenBackBy), at: takenBack.takenBackAt },
    };
  });
}

const toConsent = ({
  givenBy,
  givenAt,
  givenFor,
  wording,
  profileVersion,
}: ConsentRow): Consent => ({
  givenBy: asAccountId(givenBy),
  givenAt,
  givenFor,
  wording,
  profileVersion,
});
