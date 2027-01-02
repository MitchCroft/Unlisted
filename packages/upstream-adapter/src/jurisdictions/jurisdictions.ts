import type { PersonProfile } from '@unlisted/core';
import { parseJurisdictionExport, type Jurisdiction } from './export-format.js';
import exported from './jurisdictions.generated.json' with { type: 'json' };

export type { Jurisdiction, JurisdictionExport } from './export-format.js';

/** What the pinned upstream version supports. Made by generate.ts: never edit the JSON by hand. */
export const JURISDICTION_EXPORT = parseJurisdictionExport(exported);

const KEYS: ReadonlySet<unknown> = new Set(JURISDICTION_EXPORT.places.map(({ key }) => key));

/** Whether the pinned upstream version has this place. */
export const isKnownPlace = (place: unknown): boolean => KEYS.has(place);

/**
 * The place that upstream uses for somebody with these details. Each time it loads a record, it puts people who chose
 * the place `LEFT` in the place of their own that their state has got since, and keeps that. It writes nothing again for
 * it (`storage.moved_place`; docs/research/upstream-findings.md, section 14).
 */
export function placeInUse({
  place,
  region = '',
  country = '',
}: Pick<PersonProfile, 'place' | 'region' | 'country'>): string {
  if (place !== LEFT) return place;
  const state = plain(region);
  // A country that it does not know does not stop it.
  const code = COUNTRY_CODES.get(plain(country === '' ? 'US' : country)) ?? 'US';
  const moved = JURISDICTION_EXPORT.regions.find(
    (known) =>
      known.country === 'US' &&
      known.place === MOVED_TO &&
      [known.code, known.name, known.country + known.code].some((name) => plain(name) === state),
  );
  return moved !== undefined && code === 'US' ? MOVED_TO : place;
}
const LEFT = 'us_other';
const MOVED_TO = 'oklahoma';

/** As upstream compares names (`coverage.plain`). */
const plain = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Without the names that have no Latin letter. Nothing is left of them, so every such country would be the same. */
const COUNTRY_CODES: ReadonlyMap<string, string> = new Map(
  JURISDICTION_EXPORT.countries.flatMap(({ code, name, otherNames }) =>
    [code, name, ...otherNames]
      .filter((known) => plain(known) !== '')
      .map((known) => [plain(known), code] as const),
  ),
);

/** From every place whose first letter is known, and does not change from a day on. */
const FIRST_LETTERS: ReadonlyMap<unknown, string> = firstLetters(
  JURISDICTION_EXPORT.places.filter(({ letterChangesOn }) => letterChangesOn.length === 0),
);

/**
 * A name for the first letter that is written for somebody in this place. Two places have the same one when their
 * letters are the same word for word. Undefined when nobody can tell.
 */
export const firstLetterOf = (place: unknown): string | undefined => FIRST_LETTERS.get(place);

/**
 * It is named after the place that covers the most countries. So it keeps its name when a later version has a
 * place of its own for one of them.
 */
function firstLetters(places: readonly Jurisdiction[]): ReadonlyMap<string, string> {
  const size = ({ countries }: Jurisdiction): number =>
    countries === 'any' ? Infinity : countries.length;
  const names = new Map<string, string>();
  for (const { key, letterSha256 } of places.toSorted((a, b) => size(b) - size(a))) {
    if (letterSha256 !== null && !names.has(letterSha256)) names.set(letterSha256, key);
  }
  return new Map(
    places.flatMap(({ key, letterSha256 }) => {
      const name = letterSha256 === null ? undefined : names.get(letterSha256);
      return name === undefined ? [] : [[key, name] as const];
    }),
  );
}

const LAWS: ReadonlySet<unknown> = new Set(
  JURISDICTION_EXPORT.places.flatMap(({ law, lawInEffect }) => [law, lawInEffect]),
);

/** Whether the pinned upstream version has this law. It has none that no place uses. */
export const isKnownLaw = (law: unknown): boolean => LAWS.has(law);

/** Every place a person can choose, in upstream's order. */
export function listJurisdictions(): readonly Jurisdiction[] {
  return JURISDICTION_EXPORT.places;
}
