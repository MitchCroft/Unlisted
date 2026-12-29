import { asAccountId, asPersonId, isSamePerson } from '@unlisted/core';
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

/** The consent that was given last. Another one counts only when that is for the same details. */
export const lastConsent = sql<number>`(
  select max(number) from consent as given where given.person_id = person.id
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

export function addedPerson(person: NewPerson): ReturnType<typeof profileColumns> & {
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
): ReturnType<typeof profileColumns> & { displayName: SQL; profileVersion: number } {
  return {
    // The columns on the right have their old values here.
    displayName: sql`case when display_name = full_name then ${profile.name} else display_name end`,
    ...profileColumns(profile),
    profileVersion: basedOn + 1,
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
  const number = sql`(select coalesce(max(number), 0) + 1 from consent where person_id = ${personId})`;
  return { personId, number, profileVersion, givenBy, givenAt, givenFor, wording };
}

/** The person among these who is the same as the new one. */
export function samePerson(
  own: readonly Pick<PersonRow, 'id' | 'fullName' | 'email'>[],
  profile: PersonProfile,
): PersonId | undefined {
  const same = own.find(
    ({ fullName, email }) =>
      fullName !== null && email !== null && isSamePerson({ name: fullName, email }, profile),
  );
  return same === undefined ? undefined : asPersonId(same.id);
}

export function toPerson(row: PersonRow, consent: ConsentRow | null): Person {
  const profile = toProfile(row);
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

function toProfile(row: PersonRow): PersonProfile | undefined {
  const { fullName, email, otherEmails, city, region, country, jurisdiction } = row;
  if (fullName === null || email === null || jurisdiction === null) return undefined;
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
