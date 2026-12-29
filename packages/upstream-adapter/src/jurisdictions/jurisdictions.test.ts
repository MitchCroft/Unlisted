import { describe, expect, it } from 'vitest';
import { SUPPORTED_UPSTREAM_VERSIONS } from '../supported-versions.js';
import { parseJurisdictionExport } from './export-format.js';
import { JURISDICTION_EXPORT, listJurisdictions, type Jurisdiction } from './jurisdictions.js';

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

describe('[jurisdictions] recorded facts for 1.0.0.post202612281558', () => {
  it('has 77 places and 69 laws', () => {
    expect(listJurisdictions()).toHaveLength(77);
    expect(new Set(listJurisdictions().map((row) => row.law)).size).toBe(69);
  });

  it('has these deadlines', () => {
    const counts: Record<number, number> = {};
    for (const { deadlineDays } of listJurisdictions()) {
      counts[deadlineDays] = (counts[deadlineDays] ?? 0) + 1;
    }
    expect(counts).toEqual({ 21: 1, 30: 53, 35: 1, 40: 1, 45: 20, 90: 1 });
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
  };
  const header = { upstreamVersion: '1', asOf: '2026-12-28', datesCheckedUntil: '2029-12-28' };

  it('returns a well-formed export unchanged', () => {
    expect(parseJurisdictionExport({ ...header, places: [row] })).toEqual({
      ...header,
      places: [row],
    });
  });

  it.each([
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
