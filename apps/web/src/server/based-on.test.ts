import { describe, expect, it } from 'vitest';
import type { PersonAnswer } from '@unlisted/core';
import { newPerson } from './pretend/world.js';
import { versionIfSeen, versionOnPage } from './based-on.js';

const seen = {
  name: 'Zoe Example',
  email: 'zoe@example.org',
  city: 'York',
  country: 'United Kingdom',
  place: 'uk',
};
const answer = (details: PersonAnswer['details']): PersonAnswer => ({
  ...newPerson('zoe', 'Zoe Example').person,
  details,
  detailsVersion: 7,
});

describe('[consent] the version that a yes is for', () => {
  it('comes out of an answer only with the details that were on the page', () => {
    expect(versionIfSeen(answer({ ...seen, otherEmails: [] }), seen)).toBe(7);
    for (const other of [{ city: 'Derby' }, { place: 'other' }, { replyOnly: true }]) {
      expect(versionIfSeen(answer({ ...seen, ...other }), seen)).toBeUndefined();
    }
    expect(versionIfSeen(answer(undefined), seen)).toBeUndefined();
  });

  it('is 0 for a page without details', () => {
    expect(versionOnPage(undefined)).toBe(0);
    expect(versionOnPage(answer(seen))).toBe(7);
  });

  it('is taken from an answer nowhere else', () => {
    const files = import.meta.glob<string>(
      ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!./pretend/**', '!./based-on.ts'],
      { query: '?raw', import: 'default', eager: true },
    );
    expect(Object.keys(files).length).toBeGreaterThan(40);
    for (const [name, code] of Object.entries(files)) {
      expect(code, name).not.toMatch(/detailsVersion|details\.basedOn/);
    }
  });
});
