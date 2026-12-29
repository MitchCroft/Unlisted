import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JURISDICTION_EXPORT, type JurisdictionExport } from './jurisdictions.js';
import { compareKeys, generatedPart, renderMatrix, replaceGeneratedPart } from './matrix.js';

const document = readFileSync(
  new URL('../../../../docs/research/jurisdiction-coverage.md', import.meta.url),
  'utf8',
);

const twoPlaces: JurisdictionExport = {
  upstreamVersion: '1.0.0.post1',
  asOf: '2026-12-28',
  datesCheckedUntil: '2029-12-28',
  places: ['testland', 'exampleland'].map((key) => ({
    key,
    name: `The ${key}`,
    law: 'policy',
    lawName: 'Deletion | request',
    lawInEffect: 'policy',
    deadlineDays: 30,
    regulator: null,
    regulatorRoute: 'None known.',
    letter: 'none',
    letterSha256: null,
    dateDependent: false,
    letterChangesOn: [],
  })),
};

describe('[jurisdictions] compareKeys', () => {
  it('names a key upstream has added that has no row', () => {
    expect(compareKeys(twoPlaces, ['testland', 'exampleland', 'newland'])).toEqual({
      missing: ['newland'],
      removed: [],
    });
  });

  it('names a row whose key upstream has removed', () => {
    expect(compareKeys(twoPlaces, ['testland'])).toEqual({
      missing: [],
      removed: ['exampleland'],
    });
  });

  it('finds no difference when the keys match in any order', () => {
    expect(compareKeys(twoPlaces, ['exampleland', 'testland'])).toEqual({
      missing: [],
      removed: [],
    });
  });
});

describe('[jurisdictions] coverage document', () => {
  it('is exactly what the export renders to', () => {
    expect(generatedPart(document)).toBe(renderMatrix(JURISDICTION_EXPORT));
    expect(generatedPart(document)).toContain('`australia`');
  });

  it('no longer matches when a row is deleted from the export or the document', () => {
    const shorter = {
      ...JURISDICTION_EXPORT,
      places: JURISDICTION_EXPORT.places.filter((row) => row.key !== 'australia'),
    };
    expect(renderMatrix(shorter)).not.toBe(generatedPart(document));

    const cut = document.replace(/^\|.*`australia`.*\n/m, '');
    expect(generatedPart(cut)).not.toBe(renderMatrix(JURISDICTION_EXPORT));
  });

  it('keeps the hand-written text when the generated part is replaced', () => {
    const before = 'Intro\n\n<!-- generated:start -->\nold\n<!-- generated:end -->\n\nNotes\n';
    const after = replaceGeneratedPart(before, 'new $& text\n');
    expect(after).toBe(before.replace('old', () => 'new $& text'));
    expect(generatedPart(after)).toBe('new $& text\n');
  });

  it('refuses a document without its markers', () => {
    expect(() => generatedPart('Intro')).toThrow('generated:start');
    expect(() => replaceGeneratedPart('Intro', 'new')).toThrow('generated:start');
  });

  it('escapes a pipe so that it does not split a table cell', () => {
    expect(renderMatrix(twoPlaces)).toContain('Deletion \\| request');
  });
});
