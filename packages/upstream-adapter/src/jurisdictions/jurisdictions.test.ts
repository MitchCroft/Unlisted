import { checkPlace, suggestPlace } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_UPSTREAM_VERSIONS } from '../supported-versions.js';
import { parseJurisdictionExport } from './export-format.js';
import {
  JURISDICTION_EXPORT,
  firstLetterOf,
  listJurisdictions,
  placeInUse,
  type Jurisdiction,
} from './jurisdictions.js';

function place(key: string): Jurisdiction {
  const found = listJurisdictions().find((row) => row.key === key);
  if (found === undefined) throw new Error(`No row for ${key}`);
  return found;
}

const keysWhere = (test: (row: Jurisdiction) => boolean): string[] =>
  listJurisdictions()
    .filter(test)
    .map((row) => row.key)
    .sort();

describe('[upstream-pinning] jurisdiction export', () => {
  // If this fails after a version bump, regenerate: see docs/research/jurisdiction-coverage.md.
  it('was made from every upstream version the adapter supports', () => {
    expect(SUPPORTED_UPSTREAM_VERSIONS.length).toBeGreaterThan(0);
    for (const version of SUPPORTED_UPSTREAM_VERSIONS) {
      expect(JURISDICTION_EXPORT.upstreamVersion).toBe(version);
    }
  });
});

describe('[jurisdictions] every row is complete', () => {
  it('has unique keys and the fallback place', () => {
    const keys = listJurisdictions().map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('other');
  });

  it('has a name, a law and a deadline in whole days for each place', () => {
    expect(
      keysWhere(
        (row) =>
          row.name.trim() === '' ||
          row.lawName.trim() === '' ||
          row.regulatorRoute.trim() === '' ||
          row.regulator?.trim() === '' ||
          !Number.isInteger(row.deadlineDays) ||
          row.deadlineDays <= 0,
      ),
    ).toEqual([]);
    expect(listJurisdictions().length).toBeGreaterThan(0);
  });

  it('has a letter digest exactly when a letter is written', () => {
    expect(
      keysWhere((row) =>
        row.letter === 'none'
          ? row.letterSha256 !== null
          : !/^[0-9a-f]{64}$/.test(row.letterSha256 ?? ''),
      ),
    ).toEqual([]);
    expect(listJurisdictions().length).toBeGreaterThan(0);
  });

  it('says a place depends on the date exactly when it lists dates inside the checked period', () => {
    const { asOf, datesCheckedUntil } = JURISDICTION_EXPORT;
    expect(asOf < datesCheckedUntil).toBe(true);
    expect(
      keysWhere(
        (row) =>
          row.dateDependent !== row.letterChangesOn.length > 0 ||
          row.letterChangesOn.some((date) => date <= asOf || date > datesCheckedUntil),
      ),
    ).toEqual([]);
  });
});

describe('[jurisdictions] which places have the same first letter', () => {
  it('is known for a country that had no choice of its own before', () => {
    for (const key of ['sweden', 'france', 'germany', 'belgium', 'portugal', 'austria']) {
      expect([key, firstLetterOf(key)]).toEqual([key, 'eu']);
    }
    expect(firstLetterOf('eu')).toBe('eu');
    expect(firstLetterOf('nepal')).toBe(firstLetterOf('other'));
  });

  it('is another one for a place whose letter names another law, also in the same country', () => {
    expect(firstLetterOf('spain')).toBe('spain');
    expect(firstLetterOf('texas')).not.toBe(firstLetterOf('us_other'));
    expect(firstLetterOf('vietnam')).not.toBe(firstLetterOf('other'));
  });

  it('is not known where the words follow from the day, where there is no letter, and of no place', () => {
    const unknown = keysWhere((row) => firstLetterOf(row.key) === undefined);
    expect(unknown).toEqual(keysWhere((row) => row.dateDependent || row.letter === 'none'));
    expect(unknown).toEqual(expect.arrayContaining(['hong_kong', 'paraguay']));
    expect(firstLetterOf('atlantis')).toBeUndefined();
    expect(firstLetterOf(undefined)).toBeUndefined();
  });
});

describe('[jurisdictions] how many companies each choice of brokers writes to', () => {
  it('has three numbers for every place, none lower than the one before it', () => {
    expect(
      keysWhere(({ companies: { peopleSearch, all, allWithWorkContacts } }) => {
        return !(0 <= peopleSearch && peopleSearch <= all && all <= allWithWorkContacts);
      }),
    ).toEqual([]);
    expect(listJurisdictions().length).toBeGreaterThan(0);
  });

  it('counts the local brokers of a place too', () => {
    expect(
      keysWhere(({ letter, companies, localBrokers: { email, form, workContacts } }) => {
        const sellers = companies.allWithWorkContacts - companies.all;
        return letter === 'written' && (email + form > companies.all || workContacts > sellers);
      }),
    ).toEqual([]);
  });
});

describe('[jurisdictions] countries and regions', () => {
  const { countries, regions, places } = JURISDICTION_EXPORT;
  const codes = countries.map((country) => country.code);

  it('gives every place its country, several countries, or any', () => {
    expect(keysWhere((row) => row.countries.length === 0)).toEqual([]);
    expect(keysWhere((row) => row.countries === 'any')).toEqual(['other']);
    expect(keysWhere((row) => row.countries !== 'any' && row.countries.length > 1)).toEqual(['eu']);
  });

  it('describes every country and place that it refers to, once', () => {
    expect(new Set(codes).size).toBe(codes.length);
    const used = places.flatMap((row) => (row.countries === 'any' ? [] : row.countries));
    expect(used.filter((code) => !codes.includes(code))).toEqual([]);
    expect(regions.filter((region) => !codes.includes(region.country))).toEqual([]);
    expect(regions.map((region) => region.place).filter((key) => place(key).key !== key)).toEqual(
      [],
    );
  });

  it('never gives one name to two countries', () => {
    const plain = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const names = countries.flatMap(({ code, name, otherNames }) => [
      ...new Set([code, name, ...otherNames].map(plain)),
    ]);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it.each([
    ['colorado', 'Canada', '', { outcome: 'stop', reason: 'country-elsewhere' }],
    ['colorado', 'United States', 'Texas', { outcome: 'stop', reason: 'region-elsewhere' }],
    ['colorado', 'United States', 'Front Range', { outcome: 'confirm', reason: 'region-unclear' }],
    ['australia', 'Australia', 'Hong Kong', { outcome: 'stop', reason: 'region-elsewhere' }],
    ['australia', 'Kowloon, Hong Kong', '', { outcome: 'stop', reason: 'country-elsewhere' }],
    ['us_other', 'USA', 'Ohio', { outcome: 'ok' }],
    ['us_other', 'USA', 'Oklahoma', { outcome: 'stop', suggested: 'oklahoma' }],
    ['oklahoma', 'USA', 'Tulsa, OK', { outcome: 'ok' }],
    ['quebec', 'Canada', 'QC', { outcome: 'ok' }],
    ['china', 'China', '', { outcome: 'ok' }],
  ])('checks %s with country "%s" and region "%s"', (key, country, region, expected) => {
    expect(checkPlace(JURISDICTION_EXPORT, { place: key, country, region })).toMatchObject(
      expected,
    );
  });

  it('accepts every place with each of its own countries, and suggests one that is accepted', () => {
    const wrong = places.flatMap((row) =>
      (row.countries === 'any' ? ['KE'] : row.countries).filter((code) => {
        const country = countries.find((item) => item.code === code)?.name ?? '';
        const { options } = suggestPlace(JURISDICTION_EXPORT, { country, region: '' });
        const { outcome } = checkPlace(JURISDICTION_EXPORT, {
          place: row.key,
          country,
          region: '',
        });
        return outcome !== 'ok' || !options.includes(row.key);
      }),
    );
    expect(wrong).toEqual([]);
  });

  // These countries were part of the EU choice before they had their own, and they still are.
  it.each(['Germany', 'Belgium', 'Portugal', 'Spain', 'Austria', 'Sweden'])(
    'accepts the EU choice of somebody in %s as well',
    (country) => {
      const check = checkPlace(JURISDICTION_EXPORT, { place: 'eu', country, region: '' });
      expect(check).toEqual({ outcome: 'ok' });
    },
  );

  it('suggests a place from the country, and leaves the choice open where there are several', () => {
    const suggested = (country: string): string | null =>
      suggestPlace(JURISDICTION_EXPORT, { country, region: '' }).place;
    expect(suggested('Australia')).toBe('australia');
    expect(suggested('Poland')).toBe('eu');
    expect(suggested('Germany')).toBe('germany');
    expect(suggested('Belgium')).toBe('belgium');
    expect(suggested('Portugal')).toBe('portugal');
    expect(suggested('Spain')).toBe('spain');
    expect(suggested('France')).toBe('france');
    expect(suggested('Sweden')).toBe('sweden');
    expect(suggested('Vietnam')).toBe('vietnam');
    expect(suggested('Kenya')).toBe('other');
    expect(suggested('United States')).toBeNull();
  });
});

describe('[profile] the place that upstream uses for somebody', () => {
  it.each([
    ['us_other', 'Oklahoma', 'United States', 'oklahoma'],
    ['us_other', ' OK ', undefined, 'oklahoma'],
    ['us_other', 'us-ok', 'A country that nobody knows', 'oklahoma'],
    ['us_other', 'Oklahoma', 'США', 'oklahoma'],
    ['us_other', 'Tulsa, OK', 'United States', 'us_other'],
    ['us_other', 'Oklahoma', 'Canada', 'us_other'],
    ['us_other', 'Ohio', 'United States', 'us_other'],
    ['us_other', undefined, 'United States', 'us_other'],
    ['texas', 'Oklahoma', 'United States', 'texas'],
    ['oklahoma', 'Ohio', 'United States', 'oklahoma'],
  ])(
    'is for %s with the region "%s" and the country "%s" the place %s',
    (chosen, region, country, used) => {
      const address = {
        ...(region === undefined ? {} : { region }),
        ...(country === undefined ? {} : { country }),
      };
      expect(placeInUse({ place: chosen, ...address })).toBe(used);
    },
  );
});

describe('[jurisdictions] recorded facts for 1.0.0.post202701012339', () => {
  it('has 84 places and 76 laws', () => {
    expect(listJurisdictions()).toHaveLength(84);
    expect(new Set(listJurisdictions().map((row) => row.law)).size).toBe(76);
  });

  it('has these deadlines', () => {
    const counts: Record<number, number> = {};
    for (const { deadlineDays } of listJurisdictions()) {
      counts[deadlineDays] = (counts[deadlineDays] ?? 0) + 1;
    }
    expect(counts).toEqual({ 21: 1, 30: 59, 35: 1, 40: 1, 45: 21, 90: 1 });
  });

  it('knows 250 countries and 52 regions, and 30 countries in the EU choice', () => {
    expect(JURISDICTION_EXPORT.countries).toHaveLength(250);
    expect(JURISDICTION_EXPORT.regions).toHaveLength(52);
    expect(place('eu').countries).toHaveLength(30);
    expect(place('australia').countries).toEqual(['AU']);
  });

  it('has these numbers of local brokers', () => {
    const numbers = (key: string): unknown => place(key).localBrokers;
    expect(numbers('australia')).toEqual({ email: 8, form: 4, workContacts: 0 });
    expect(numbers('uk')).toEqual({ email: 38, form: 3, workContacts: 3 });
    expect(numbers('eu')).toEqual({ email: 92, form: 9, workContacts: 14 });
    expect(numbers('germany')).toEqual({ email: 94, form: 9, workContacts: 15 });
    expect(numbers('canada_other')).toEqual({ email: 3, form: 1, workContacts: 1 });
    expect(numbers('quebec')).toEqual({ email: 3, form: 1, workContacts: 1 });
    expect(numbers('colorado')).toEqual({ email: 8, form: 18, workContacts: 1 });
    expect(numbers('oklahoma')).toEqual({ email: 7, form: 19, workContacts: 1 });
    expect(place('india').localBrokers.workContacts).toBe(3);
    const none = keysWhere(({ localBrokers: { email, form, workContacts } }) => {
      return email + form + workContacts === 0;
    });
    expect(none).toEqual([
      'albania',
      'bosnia_herzegovina',
      'colombia',
      'ecuador',
      'israel',
      'moldova',
      'montenegro',
      'north_macedonia',
      'other',
      'peru',
      'philippines',
      'serbia',
      'south_korea',
      'turkey',
      'ukraine',
      'uruguay',
    ]);
  });

  it.each([
    ['australia', 41, 726, 732],
    ['uk', 44, 758, 766],
    ['california', 53, 746, 750],
    ['oklahoma', 52, 740, 744],
    ['us_other', 51, 738, 742],
    ['india', 41, 718, 727],
    ['eu', 43, 814, 832],
    ['germany', 44, 819, 839],
    ['belgium', 43, 815, 834],
    ['portugal', 43, 815, 834],
    ['other', 39, 713, 716],
    ['china', 0, 0, 8],
    ['hong_kong', 0, 0, 7],
    ['macao', 0, 0, 6],
    ['taiwan', 0, 0, 7],
  ])(
    'writes to these numbers of companies in %s',
    (key, peopleSearch, all, allWithWorkContacts) => {
      expect(place(key).companies).toEqual({ peopleSearch, all, allWithWorkContacts });
    },
  );

  it('writes to nobody without sellers of work contacts only where it writes no letter', () => {
    expect(keysWhere((row) => row.companies.all === 0)).toEqual([
      'china',
      'hong_kong',
      'macao',
      'taiwan',
    ]);
    expect(keysWhere((row) => row.companies.peopleSearch === 0)).toHaveLength(4);
    expect(keysWhere((row) => row.companies.allWithWorkContacts === row.companies.all)).toEqual([]);
  });

  it('names no regulator for nine places', () => {
    expect(keysWhere((row) => row.regulator === null)).toEqual([
      'belize',
      'bhutan',
      'guatemala',
      'guyana',
      'honduras',
      'nepal',
      'other',
      'suriname',
      'trinidad_tobago',
    ]);
  });

  it('writes no ordinary letter for four places', () => {
    expect(keysWhere((row) => row.letter === 'none')).toEqual([
      'china',
      'hong_kong',
      'macao',
      'taiwan',
    ]);
  });

  it('does not yet rely on the Paraguayan law, and on every other law it does', () => {
    expect(place('paraguay')).toMatchObject({ law: 'ley_7593', lawInEffect: 'policy' });
    expect(keysWhere((row) => row.law !== row.lawInEffect)).toEqual(['paraguay']);
  });

  it('changes the wording for three places on known dates', () => {
    expect(keysWhere((row) => row.dateDependent)).toEqual(['india', 'montenegro', 'paraguay']);
    expect(place('india').letterChangesOn).toEqual(['2027-05-13']);
    expect(place('montenegro').letterChangesOn).toEqual(['2027-03-19']);
    expect(place('paraguay').letterChangesOn).toEqual(['2027-11-27']);
  });
});

describe('[jurisdictions] parseJurisdictionExport', () => {
  const row = {
    key: 'testland',
    name: 'Testland',
    law: 'policy',
    lawName: 'Deletion request',
    lawInEffect: 'policy',
    deadlineDays: 30,
    regulator: null,
    regulatorRoute: 'None known.',
    letter: 'none',
    letterSha256: null,
    dateDependent: false,
    letterChangesOn: [],
    countries: ['TL'],
    localBrokers: { email: 1, form: 0, workContacts: 2 },
    companies: { peopleSearch: 4, all: 70, allWithWorkContacts: 72 },
  };
  const header = {
    upstreamVersion: '1',
    asOf: '2026-12-28',
    datesCheckedUntil: '2029-12-28',
    countries: [{ code: 'TL', name: 'Testland', otherNames: ['testia'] }],
    regions: [{ country: 'TL', code: 'TS', name: 'Test State', place: 'testland' }],
  };

  it('returns a well-formed export unchanged', () => {
    expect(parseJurisdictionExport({ ...header, places: [row] })).toEqual({
      ...header,
      places: [row],
    });
  });

  it('returns a place that covers any country', () => {
    const places = [{ ...row, countries: 'any' }];
    expect(parseJurisdictionExport({ ...header, places }).places).toEqual(places);
  });

  it.each([
    ['no countries for a place', { ...header, places: [{ ...row, countries: [] }] }, 'countries'],
    ['an unknown word', { ...header, places: [{ ...row, countries: 'some' }] }, 'countries'],
    [
      'a broker number that is not whole',
      { ...header, places: [{ ...row, localBrokers: { ...row.localBrokers, form: 0.5 } }] },
      'localBrokers.form',
    ],
    [
      'a number of companies that is not whole',
      { ...header, places: [{ ...row, companies: { ...row.companies, all: 70.5 } }] },
      'companies.all',
    ],
    [
      'a number of companies with sellers of work contacts that is not whole',
      {
        ...header,
        places: [{ ...row, companies: { ...row.companies, allWithWorkContacts: 72.5 } }],
      },
      'companies.allWithWorkContacts',
    ],
    [
      'a place without them',
      { ...header, places: [{ ...row, companies: undefined }] },
      'companies',
    ],
    ['a missing header field', { places: [row] }, 'upstreamVersion'],
    ['no list of places', header, 'places'],
    ['a row that is not an object', { ...header, places: ['testland'] }, 'places[0]'],
    ['a wrong type', { ...header, places: [{ ...row, deadlineDays: '30' }] }, 'deadlineDays'],
    ['an unknown letter value', { ...header, places: [{ ...row, letter: 'maybe' }] }, 'letter'],
    [
      'a date that is not text',
      { ...header, places: [{ ...row, letterChangesOn: [1] }] },
      'letterChangesOn',
    ],
  ])('refuses %s and names the field', (_what, value, field) => {
    expect(() => parseJurisdictionExport(value)).toThrow(field);
  });
});
