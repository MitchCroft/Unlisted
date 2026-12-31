import {
  suggestPlace,
  type PersonAnswer,
  type PersonProfile,
  type PlaceAnswer,
  type PlaceList,
} from '@unlisted/core';

/** What stands in the fields, as it was typed. */
export interface Typed {
  readonly name: string;
  readonly email: string;
  /** One address on each line. */
  readonly others: string;
  readonly replyOnly: boolean;
  readonly country: string;
  readonly region: string;
  readonly city: string;
  /** The place that somebody chose. Undefined while the app finds it out from the country and region. */
  readonly place: string | undefined;
  /** Empty when it is the same as the full name. */
  readonly displayName: string;
}

const EMPTY: Typed = {
  name: '',
  email: '',
  others: '',
  replyOnly: false,
  country: '',
  region: '',
  city: '',
  place: undefined,
  displayName: '',
};

/** What the fields hold for somebody who is saved, or for somebody new. */
export function typedFrom(person: PersonAnswer | undefined, places: PlaceList): Typed {
  const details = person?.details;
  if (person === undefined || details === undefined) return EMPTY;
  const { name, email, otherEmails = [], replyOnly = false, ...where } = details;
  const { country = '', region = '', city = '', place } = where;
  return {
    name,
    email,
    others: otherEmails.join('\n'),
    replyOnly,
    country,
    region,
    city,
    place: suggestPlace(places, { country, region }).place === place ? undefined : place,
    displayName: person.displayName === name ? '' : person.displayName,
  };
}

export const otherEmails = ({ others }: Pick<Typed, 'others'>): readonly string[] =>
  others
    .split(/[\n,;]+/)
    .map((address) => address.trim())
    .filter((address) => address !== '');

/** The place that counts: the one that was chosen, or else the one that follows from the address. */
export const placeKey = (
  typed: Pick<Typed, 'country' | 'region' | 'place'>,
  list: PlaceList,
): string => typed.place ?? suggestPlace(list, typed).place ?? '';

/** What the server gets. `checkProfile` says whether it can be saved. */
export const profileFrom = (typed: Typed, places: PlaceList): PersonProfile => ({
  name: typed.name,
  email: typed.email,
  otherEmails: otherEmails(typed),
  replyOnly: typed.replyOnly,
  city: typed.city,
  region: typed.region,
  country: typed.country,
  place: placeKey(typed, places),
});

/** A new country takes a chosen place away. So does a region that says by itself which place it is. */
export function withCountry(typed: Typed, country: string): Typed {
  return { ...typed, country, place: undefined };
}
export function withRegion(typed: Typed, region: string, places: PlaceList): Typed {
  const known = suggestPlace(places, { country: typed.country, region }).place !== null;
  return { ...typed, region, place: known ? undefined : typed.place };
}

/**
 * What to call a place within a sentence. Some places on the list are only a part of a country, or stand
 * for many countries, and have names such as "Another US state". Then it is the country.
 */
export function nameOfPlace(
  { place, name, countries }: PlaceAnswer,
  country: string,
  { regions }: PlaceList,
): string {
  const isRegion = regions.filter((region) => region.place === place).length === 1;
  return countries !== 'any' && isRegion ? name : country;
}
