/**
 * Finds the place to choose for where a person lives, and checks that the rest of the address does
 * not contradict the chosen place: letters state it in the person's name. The list is an argument,
 * because core has none of its own.
 */
export interface PlaceList {
  readonly places: readonly Place[];
  readonly countries: readonly Country[];
  /** The states and provinces that decide which place a person lives in. */
  readonly regions: readonly Region[];
}

export interface Place {
  readonly key: string;
  /** Codes of the countries it covers, or `any` for the choice "anywhere else". */
  readonly countries: readonly string[] | 'any';
}

export interface Country {
  readonly code: string;
  readonly name: string;
  readonly otherNames: readonly string[];
}

export interface Region {
  /** Code of the country it is in. */
  readonly country: string;
  readonly code: string;
  readonly name: string;
  /** Key of the place that a person who lives there chooses. */
  readonly place: string;
}

/** As the person typed it. */
export interface Address {
  readonly country: string;
  readonly region: string;
}

export type PlaceCheck =
  | { readonly outcome: 'ok' }
  /** The words are not known, or fit more than one reading: ask whether the place is right. */
  | { readonly outcome: 'confirm'; readonly reason: 'country-unclear' | 'region-unclear' }
  /** Do not go on. `suggested` is the place that the address points to, when there is just one. */
  | {
      readonly outcome: 'stop';
      readonly reason:
        'place-unknown' | 'country-missing' | 'country-elsewhere' | 'region-elsewhere';
      readonly suggested: string | null;
    };

export interface PlaceSuggestion {
  /** Null when the country has several places and the region does not tell which. */
  readonly place: string | null;
  /** Every place that covers the country. Empty when the country is not known. */
  readonly options: readonly string[];
}

/** The place to offer first. The person can change it; `checkPlace` judges the final choice. */
export function suggestPlace(list: PlaceList, address: Address): PlaceSuggestion {
  const country = findCountry(list, address.country);
  if (country === undefined) return { place: null, options: [] };
  const options = placesCovering(list, country).map((place) => place.key);
  const ownPlaces = list.places.filter(
    (place) => place.countries.length === 1 && place.countries[0] === country,
  );
  const only = ownPlaces.length === 1 ? ownPlaces[0]?.key : undefined;
  if (only !== undefined) return { place: only, options };
  if (options.length === 1) return { place: options[0] ?? null, options };
  const found = findRegion(list, address.region, [country]);
  return { place: found.kind === 'region' ? found.region.place : null, options };
}

export function checkPlace(
  list: PlaceList,
  chosen: Address & { readonly place: string },
): PlaceCheck {
  const stop = (reason: Extract<PlaceCheck, { outcome: 'stop' }>['reason']): PlaceCheck => ({
    outcome: 'stop',
    reason,
    suggested: suggestPlace(list, chosen).place,
  });
  const place = list.places.find((candidate) => candidate.key === chosen.place);
  if (place === undefined) return stop('place-unknown');
  if (compact(chosen.country) === '') return stop('country-missing');

  const country = findCountry(list, chosen.country);
  if (country !== undefined && !placesCovering(list, country).includes(place)) {
    return stop('country-elsewhere');
  }
  const region = checkRegion(list, place, country, chosen.region);
  if (region.outcome !== 'stop' && country === undefined) {
    return { outcome: 'confirm', reason: 'country-unclear' };
  }
  return region;
}

function checkRegion(
  list: PlaceList,
  place: Place,
  country: string | undefined,
  text: string,
): PlaceCheck {
  if (compact(text) === '') return { outcome: 'ok' };
  const unclear: PlaceCheck = { outcome: 'confirm', reason: 'region-unclear' };
  const elsewhere = (suggested: string | null): PlaceCheck => ({
    outcome: 'stop',
    reason: 'region-elsewhere',
    suggested,
  });
  const given = country === undefined ? [] : [country];
  const own = place.countries === 'any' ? given : place.countries;
  const found = findRegion(list, text, own);
  switch (found.kind) {
    case 'region': {
      if (found.region.place === place.key) return { outcome: 'ok' };
      // Abroad, only the name of a place on the list counts. Florida is also a part of Uruguay, and
      // is no place of its own.
      const isPlace =
        list.regions.filter((other) => other.place === found.region.place).length === 1;
      return own.includes(found.region.country) || isPlace
        ? elsewhere(found.region.place)
        : unclear;
    }
    case 'country': {
      const places = placesCovering(list, found.country);
      return places.some((other) => other.countries === 'any')
        ? unclear
        : elsewhere(places.length === 1 ? (places[0]?.key ?? null) : null);
    }
    case 'code':
      return unclear;
    case 'own-country':
    case 'unknown':
      // Where a place is a part of a country, the region has to show that it is the right part.
      if (list.regions.some((region) => region.place === place.key)) return unclear;
      return found.kind === 'unknown' && mentionsAnotherPlace(list, text, own)
        ? unclear
        : { outcome: 'ok' };
  }
}

type FoundRegion =
  | { readonly kind: 'region'; readonly region: Region }
  | { readonly kind: 'country'; readonly country: string }
  /** Short codes mean different things in different countries, so one from abroad proves nothing. */
  | { readonly kind: 'code' }
  | { readonly kind: 'own-country' }
  | { readonly kind: 'unknown' };

/**
 * What a region names. All of the text is tried first. After that only its last part counts, as in
 * "Austin, Texas", or the one before it when the last is the person's own country.
 */
function findRegion(list: PlaceList, text: string, ownCountries: readonly string[]): FoundRegion {
  const whole = findRegionName(list, text, ownCountries);
  if (whole.kind !== 'unknown') return whole;
  let result: FoundRegion = whole;
  for (const part of splitParts(text).reverse()) {
    result = findRegionName(list, part, ownCountries);
    if (result.kind !== 'own-country') return result;
  }
  return result;
}

function findRegionName(
  list: PlaceList,
  text: string,
  ownCountries: readonly string[],
): FoundRegion {
  const name = compact(text);
  if (name === '') return { kind: 'unknown' };
  const ownRegion = list.regions.find(
    (region) =>
      ownCountries.includes(region.country) &&
      [region.code, region.name].some((known) => compact(known) === name),
  );
  if (ownRegion !== undefined) return { kind: 'region', region: ownRegion };
  const country = list.countries.find((candidate) => hasName(candidate, name))?.code;
  if (country !== undefined && ownCountries.includes(country)) return { kind: 'own-country' };
  const region = list.regions.find((candidate) => compact(candidate.name) === name);
  if (region !== undefined) return { kind: 'region', region };
  if (country === undefined) return { kind: 'unknown' };
  return /^[a-z]{1,3}$/.test(name) ? { kind: 'code' } : { kind: 'country', country };
}

/** Whether a longer text contains another country or region as whole words, such as "Kowloon Hong Kong". */
function mentionsAnotherPlace(
  list: PlaceList,
  text: string,
  ownCountries: readonly string[],
): boolean {
  const padded = ` ${words(text)} `;
  return [
    ...list.countries.filter((country) => !ownCountries.includes(country.code)),
    ...list.regions,
  ].some(({ name }) => padded.includes(` ${words(name)} `));
}

function placesCovering(list: PlaceList, country: string): readonly Place[] {
  const listed = list.places.filter(
    (place) => place.countries !== 'any' && place.countries.includes(country),
  );
  return listed.length > 0 ? listed : list.places.filter((place) => place.countries === 'any');
}

/** The country's code, or undefined when the text names none, or several. */
function findCountry(list: PlaceList, text: string): string | undefined {
  const named = (part: string): string | undefined => {
    const name = compact(part);
    return list.countries.find((country) => hasName(country, name))?.code;
  };
  const whole = named(text);
  if (whole !== undefined) return whole;
  const [first, ...others] = new Set(
    splitParts(text)
      .map(named)
      .filter((code) => code !== undefined),
  );
  return others.length === 0 ? first : undefined;
}

function hasName(country: Country, name: string): boolean {
  return [country.code, country.name, ...country.otherNames].some(
    (known) => compact(known) === name,
  );
}

function splitParts(text: string): string[] {
  return text.split(/[,;/()\n]+/u).filter((part) => compact(part) !== '');
}

/** Lower case, without accents, with one space between words, so that "Québec" is "quebec". */
function words(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function compact(text: string): string {
  return words(text).replaceAll(' ', '');
}
