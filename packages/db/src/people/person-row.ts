import { UnreadablePersonError, asAccountId, asPersonId, isSamePerson } from '@unlisted/core';
import type {
  Consent,
  NewConsent,
  NewPerson,
  Person,
  PersonId,
  PersonProfile,
  PersonSettings,
} from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type PersonRow = typeof schema.person.$inferSelect;
type ConsentRow = typeof schema.consent.$inferSelect;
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
>;

/**
 * No consent has this number or a higher one, unless it is damaged. SQLite sorts text and bytes above
 * every number, so they are not below it either. Written into the SQL, because Postgres would take a
 * parameter for the type of the column, which is smaller.
 */
const TOO_HIGH = Number.MAX_SAFE_INTEGER;
const tooHigh = sql.raw(String(TOO_HIGH));

/**
 * The number of the consent that was given last. Another one counts only when that is for the same
 * details. One whose number is damaged is found when it is for the details as they are now, so that
 * `toPerson` can say so. After a repair these are other ones, and it is in nobody's way any more.
 */
export const lastConsent = sql<number>`(
  select max(number) from consent as given where given.person_id = person.id
    and (given.number < ${tooHigh} or given.profile_version = person.profile_version)
)`;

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

type ProfileColumns = ReturnType<typeof profileColumns>;

export function addedPerson(person: NewPerson): ProfileColumns & {
  id: PersonId;
  ownerAccountId: string;
  displayName: string;
  startingSet: PersonSettings['startingSet'];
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
    reviewMode: person.reviewMode,
    // Nothing reads it yet. The feature that pauses or finishes a person defines the other values.
    status: 'active',
  };
}

export function changedProfile(
  basedOn: number,
  profile: PersonProfile,
): ProfileColumns & { displayName: SQL; profileVersion: number } {
  return {
    // The columns on the right have their old values here.
    displayName: sql`case when display_name = full_name then ${profile.name} else display_name end`,
    ...profileColumns(profile),
    profileVersion: basedOn + 1,
  };
}

/**
 * Writes every column that `toPerson` reads, because any of them may be the damaged one. `versions` are
 * all versions of the profile that anything was stored for, as they are in the database. The new one is
 * higher than each of them, so that no earlier consent counts. Whatever else comes to keep a version has
 * to be among them.
 */
export function replacedPerson(
  versions: readonly { readonly version: unknown }[],
  profile: PersonProfile,
): ProfileColumns &
  Pick<PersonRow, 'displayName' | 'startingSet' | 'reviewMode' | 'profileVersion'> {
  const known = versions
    .map(({ version }) => version)
    .filter((version): version is number => Number.isSafeInteger(version));
  return {
    displayName: profile.name,
    ...profileColumns(profile),
    startingSet: 'people-search',
    reviewMode: 'every_batch',
    profileVersion: Math.max(0, ...known) + 1,
  };
}

/** Names each column, so that nothing else can come in with the settings. Never empty. */
export function changedSettings({
  displayName,
  startingSet,
  reviewMode,
}: Partial<PersonSettings>): {
  displayName: string | SQL;
  startingSet?: PersonSettings['startingSet'];
  reviewMode?: string;
} {
  return {
    displayName: displayName ?? sql`display_name`,
    ...(startingSet === undefined ? {} : { startingSet }),
    ...(reviewMode === undefined ? {} : { reviewMode }),
  };
}

export function addedConsent(
  personId: PersonId,
  profileVersion: number,
  { givenBy, givenAt, givenFor, wording }: NewConsent,
): Omit<ConsentRow, 'number'> & { number: SQL } {
  const number = sql`(
    select coalesce(max(number), 0) + 1 from consent
    where person_id = ${personId} and number < ${tooHigh}
  )`;
  return { personId, number, profileVersion, givenBy, givenAt, givenFor, wording };
}

/**
 * Another person of the account whom these details make the same as the one with `personId`. Nobody, if
 * they are the same already. The names come as they are stored: one that is damaged cannot be compared,
 * and must not get in the way of the others.
 */
export function sameAsAnother(
  own: readonly { readonly id: string; readonly fullName: unknown; readonly email: unknown }[],
  personId: PersonId,
  profile: PersonProfile,
): PersonId | undefined {
  const same = own.filter(
    ({ fullName: name, email }) =>
      typeof name === 'string' &&
      typeof email === 'string' &&
      isSamePerson({ name, email }, profile),
  );
  const [first] = same;
  return first === undefined || same.some(({ id }) => id === personId)
    ? undefined
    : asPersonId(first.id);
}

export function toPerson(row: ReadRow, consent: ConsentRow | null): Person {
  const profile = toProfile(row);
  if (consent !== null && consent.number >= TOO_HIGH) {
    throw new UnreadablePersonError(asPersonId(row.id), 'consent.number');
  }
  return {
    id: asPersonId(row.id),
    displayName: row.displayName,
    // Of anything that this version of the app does not know, the choice that sends least.
    startingSet: row.startingSet === 'all' ? 'all' : 'people-search',
    reviewMode: 'every_batch',
    profile,
    profileVersion: row.profileVersion,
    consent: profile === undefined || consent === null ? undefined : toConsent(consent),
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

export const toConsent = ({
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
