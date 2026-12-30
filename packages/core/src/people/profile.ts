import type { PersonProfile } from '../ports/upstream.js';
import { checkPlace, type PlaceCheck, type PlaceList } from '../places/places.js';
import { Problems, checkLine, tidySpaces, type PersonProblem } from './problems.js';
import type { PROBLEMS } from './strings.js';

export type ProfileCheck =
  | {
      readonly ok: true;
      readonly profile: PersonProfile;
      /** The app cannot tell whether the place fits the address: ask the person before saving. */
      readonly unclear: 'country' | 'region' | undefined;
    }
  | { readonly ok: false; readonly problems: readonly PersonProblem[] };

/**
 * Checks the details that letters state, from a request. Use only the profile it returns: it is tidied,
 * and holds nothing but the fields of `PersonProfile`. It refuses what upstream refuses
 * (docs/research/upstream-findings.md), so that no job fails because of what somebody typed.
 */
export function checkProfile(input: unknown, places: PlaceList): ProfileCheck {
  const problems = new Problems();
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    problems.add('profile', 'notDetails');
    return { ok: false, problems: problems.list };
  }
  const fields: Readonly<Record<string, unknown>> = { ...input };
  if (!Object.keys(fields).every((name) => FIELDS.includes(name))) {
    problems.add('profile', 'unknownField');
  }

  const name = checkLine(fields['name'], 'name', problems);
  if (!problems.has('name') && !/\p{L}/u.test(seen(name ?? ''))) problems.add('name', 'noName');
  const email = checkEmail(fields['email'], 'email', problems);
  const otherEmails = checkOtherEmails(fields['otherEmails'], email, problems);
  const replyOnly = fields['replyOnly'] ?? false;
  if (typeof replyOnly !== 'boolean') problems.add('replyOnly', 'notYesOrNo');
  else if (replyOnly && otherEmails?.length === 0) problems.add('replyOnly', 'nothingToSearch');

  const city = checkLine(fields['city'], 'city', problems);
  const region = checkLine(fields['region'], 'region', problems);
  const country = checkLine(fields['country'], 'country', problems);
  const place = typeof fields['place'] === 'string' ? fields['place'] : '';
  let fit: PlaceCheck = { outcome: 'ok' };
  if (!problems.has('region') && !problems.has('country')) {
    fit = checkPlace(places, { place, country: country ?? '', region: region ?? '' });
    if (fit.outcome === 'stop') problems.add(...ELSEWHERE[fit.reason]);
  }

  if (problems.list.length > 0 || name === undefined || email === undefined) {
    return { ok: false, problems: problems.list };
  }
  return {
    ok: true,
    profile: {
      name,
      email,
      ...(otherEmails === undefined || otherEmails.length === 0 ? {} : { otherEmails }),
      ...(replyOnly === true ? { replyOnly } : {}),
      ...(city === undefined ? {} : { city }),
      ...(region === undefined ? {} : { region }),
      ...(country === undefined ? {} : { country }),
      place,
    },
    unclear:
      fit.outcome !== 'confirm'
        ? undefined
        : fit.reason === 'country-unclear'
          ? 'country'
          : 'region',
  };
}

const FIELDS: readonly string[] = [
  'name',
  'email',
  'otherEmails',
  'replyOnly',
  'city',
  'region',
  'country',
  'place',
] satisfies (keyof PersonProfile)[];

const ELSEWHERE: Readonly<
  Record<
    Extract<PlaceCheck, { outcome: 'stop' }>['reason'],
    readonly ['place' | 'country' | 'region', keyof typeof PROBLEMS]
  >
> = {
  'place-unknown': ['place', 'noPlace'],
  'country-missing': ['country', 'noCountry'],
  'country-elsewhere': ['country', 'countryElsewhere'],
  'region-elsewhere': ['region', 'regionElsewhere'],
};

const MAX_OTHER_EMAILS = 20;

/** One address: no name around it, no comma, which upstream splits at, and nothing invisible (`DI`). */
const EMAIL =
  /^[^\s@,;<>()"\p{C}\p{DI}]+@(?:[^\s@,;<>()"\p{C}\p{DI}.]+\.)+[^\s@,;<>()"\p{C}\p{DI}.]+$/u;

function checkEmail(
  value: unknown,
  field: 'email' | 'otherEmails',
  problems: Problems,
): string | undefined {
  const text = checkLine(value, field, problems);
  if (problems.has(field)) return undefined;
  if (text !== undefined && EMAIL.test(text)) return text;
  problems.add(field, field);
  return undefined;
}

/** Undefined when they were refused. */
function checkOtherEmails(
  value: unknown,
  email: string | undefined,
  problems: Problems,
): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_OTHER_EMAILS) {
    problems.add('otherEmails', Array.isArray(value) ? 'tooManyEmails' : 'otherEmails');
    return undefined;
  }
  const found = new Map<string, string>();
  for (const item of value as readonly unknown[]) {
    const other = checkEmail(item, 'otherEmails', problems);
    if (other === undefined) return undefined;
    if (!found.has(fold(other))) found.set(fold(other), other);
  }
  if (email !== undefined && found.has(fold(email))) problems.add('otherEmails', 'sameEmail');
  return [...found.values()];
}

/**
 * What somebody can see of a line of text. Left out are the characters that only format a text, and those
 * that Unicode says to show as nothing (`DI`), some of which are letters and marks. A name keeps them,
 * because some languages need them.
 */
export const seen = (text: string): string => tidySpaces(text.replace(/[\p{Cf}\p{DI}]/gu, ''));

/** The same for two spellings that look the same but for the capitals. */
const fold = (text: string): string => seen(text).normalize('NFC').toLowerCase();

/** Somebody with the same name and the same address for requests: adding them again is a mistake. */
export function isSamePerson(
  some: Pick<PersonProfile, 'name' | 'email'>,
  other: Pick<PersonProfile, 'name' | 'email'>,
): boolean {
  return fold(some.name) === fold(other.name) && fold(some.email) === fold(other.email);
}

/** Whether letters state the same with both. A field that is empty is the same as one left out. */
export function isSameProfile(some: PersonProfile, other: PersonProfile): boolean {
  const stated = (profile: PersonProfile): string =>
    JSON.stringify([
      profile.name,
      profile.email,
      profile.otherEmails ?? [],
      profile.replyOnly ?? false,
      profile.city ?? '',
      profile.region ?? '',
      profile.country ?? '',
      profile.place,
    ]);
  return stated(some) === stated(other);
}
