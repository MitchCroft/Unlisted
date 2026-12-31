import { describe, expect, it } from 'vitest';
import type { PersonProfile } from '../ports/upstream.js';
import type { PersonField } from './problems.js';
import { checkProfile, isSamePerson } from './profile.js';
import { BEN, PLACES, ZOE } from './test-support.js';

type Input = Readonly<Record<string, unknown>>;

const check = (input: unknown): ReturnType<typeof checkProfile> => checkProfile(input, PLACES);
const accepted = (input: unknown): PersonProfile => {
  const result = check(input);
  if (!result.ok) throw new Error(result.problems.map(({ message }) => message).join('\n'));
  return result.profile;
};
/** The fields that were refused. */
const refused = (input: unknown): readonly PersonField[] => {
  const result = check(input);
  return result.ok ? [] : result.problems.map(({ field }) => field);
};

describe('[onboarding] details that are complete', () => {
  it('are returned as they were typed', () => {
    expect(check(ZOE)).toEqual({ ok: true, profile: ZOE, unclear: undefined });
    expect(check(BEN)).toEqual({ ok: true, profile: BEN, unclear: undefined });
  });

  it('are accepted again after they were stored', () => {
    const first = accepted({ ...ZOE, name: ' Zoë   Example ', city: '\u00a0Hobart' });
    expect(first).toEqual(ZOE);
    expect(check(JSON.parse(JSON.stringify(first)))).toMatchObject({ profile: ZOE });
  });

  it('can have a name of one word, and a name in any script', () => {
    for (const name of ['Zoë', '王小明', 'علی\u200cرضا نمونه', "O'Example-Smith Jr."]) {
      expect(accepted({ ...ZOE, name }).name).toBe(name);
    }
  });

  it('hold nothing for a field that was left empty', () => {
    const empty = { otherEmails: [], replyOnly: false, region: ' ' };
    const profile = accepted({ ...BEN, ...empty });
    expect(profile).toEqual(BEN);
    expect(Object.keys(profile).sort()).toEqual(['city', 'country', 'email', 'name', 'place']);
  });

  it.each([
    ['a letter that is only a gap', '\u3164'],
    ['an empty braille pattern', '\u2800'],
    ['several of them, with spaces', ' \u2800 \u200b\u3164\u2800\ufe0f '],
  ])('hold nothing for a field in which there is nothing to read: %s', (_what, blank) => {
    expect(accepted({ ...BEN, region: blank })).toEqual(BEN);
    // The place decides which law the letters use, and they state the country.
    for (const place of ['uk', 'other']) {
      expect(check({ ...BEN, place, country: blank })).toEqual(
        check({ ...BEN, place, country: '' }),
      );
      expect(refused({ ...BEN, place, country: blank })).toEqual(['country']);
    }
    expect(refused({ ...BEN, name: blank })).toEqual(['name']);
    expect(refused({ ...BEN, email: blank })).toEqual(['email']);
    expect(refused({ ...BEN, city: blank })).toEqual(['city']);
  });

  it('keep every character of a field in which there is something to read', () => {
    for (const city of ['Ho\u200cbart', 'Hobart\ufe0f', '\u2813\u2800\u2815', '1']) {
      expect(accepted({ ...ZOE, city }).city).toBe(city);
    }
  });

  it('lose the invisible marks that come along when an address is copied', () => {
    const marked = { name: '\u202aZoë\u202c Example', email: '\u2068requests@example.org\u2069' };
    expect(accepted({ ...ZOE, ...marked })).toEqual(ZOE);
  });

  it('name each other address once', () => {
    const otherEmails = ['zoe@example.net', ' ZOE@example.net ', 'zoe.example@example.com'];
    expect(accepted({ ...ZOE, otherEmails })).toEqual(ZOE);
  });
});

describe('[onboarding] details that upstream or a broker could not use', () => {
  it.each<[string, Input, PersonField]>([
    ['no name', { name: ' ' }, 'name'],
    ['a name without a letter', { name: '123 -' }, 'name'],
    ['a name that nobody can see', { name: '\u3164 \u034f\ufe0f\u115f\u200b' }, 'name'],
    ['a name that is no text', { name: 5 }, 'name'],
    ['a line break in the name', { name: 'marker\nBcc: marker@example.org' }, 'name'],
    ['a name that is far too long', { name: 'marker'.repeat(100) }, 'name'],
    ['no address', { email: '' }, 'email'],
    ['an address without an @', { email: 'marker.example.org' }, 'email'],
    ['an address without a domain', { email: 'marker@localhost' }, 'email'],
    ['two addresses', { email: 'marker@example.org, other@example.org' }, 'email'],
    ['a name around the address', { email: 'Marker <marker@example.org>' }, 'email'],
    ['only brackets around the address', { email: '<marker@example.org>' }, 'email'],
    ['a hidden character in the address', { email: 'marker\u200b@example.org' }, 'email'],
    ['a hidden letter in the address', { email: 'marker\u3164@example.org' }, 'email'],
    ['a hidden mark in the address', { email: 'marker@exam\u034fple.org' }, 'email'],
    [
      'a hidden mark in the last part of the address',
      { email: 'marker@example.org\ufe0f' },
      'email',
    ],
    [
      'a hidden letter in another address',
      { otherEmails: ['marker\u3164@example.net'] },
      'otherEmails',
    ],
    ['an address that is far too long', { email: `${'a'.repeat(300)}@example.org` }, 'email'],
    ['other addresses that are no list', { otherEmails: 'marker@example.org' }, 'otherEmails'],
    ['two addresses in one', { otherEmails: ['a@example.net,marker@example.net'] }, 'otherEmails'],
    ['an empty other address', { otherEmails: ['zoe@example.net', ' '] }, 'otherEmails'],
    ['the first address again', { otherEmails: ['Requests@example.org'] }, 'otherEmails'],
    ['nothing to search by', { otherEmails: [] }, 'replyOnly'],
    ['neither yes nor no', { replyOnly: 'marker' }, 'replyOnly'],
    ['a hidden character in the city', { city: 'marker\u0007' }, 'city'],
    ['half a character in the region', { region: 'marker\ud83d' }, 'region'],
    ['a city that is no text', { city: ['marker'] }, 'city'],
    ['no city, which letters state', { city: undefined }, 'city'],
    ['a place that is not on the list', { place: 'marker' }, 'place'],
    ['no place', { place: undefined }, 'place'],
    ['no country, which letters state', { country: undefined }, 'country'],
  ])('refuses %s, and does not repeat it', (_what, change, field) => {
    const result = check({ ...ZOE, ...change });
    expect(result).toMatchObject({ ok: false, problems: [{ field }] });
    expect(JSON.stringify(result)).not.toMatch(/marker/i);
    expect(JSON.stringify(result)).not.toContain('requests@');
  });

  it('names every field that is wrong at once', () => {
    const wrong = { ...ZOE, name: '', email: 'x', city: '\u0000', place: 'nowhere' };
    expect(refused(wrong)).toEqual(['name', 'email', 'city', 'place']);
  });

  it('refuses a field that it does not know, so that nothing typed is dropped without a word', () => {
    expect(refused({ ...ZOE, birthday: 'marker' })).toEqual(['profile']);
    expect(JSON.stringify(check({ ...ZOE, birthday: 'marker' }))).not.toMatch(/marker|birthday/);
  });

  it.each([undefined, null, 'marker', 5, [ZOE]])('refuses %j in place of details', (input) => {
    expect(refused(input)).toEqual(['profile']);
  });

  it('takes no more than 20 other addresses', () => {
    const many = Array.from({ length: 21 }, (_, i) => `zoe${String(i)}@example.net`);
    expect(refused({ ...ZOE, otherEmails: many })).toEqual(['otherEmails']);
    expect(accepted({ ...ZOE, otherEmails: many.slice(1) }).otherEmails).toHaveLength(20);
  });

  it('is quick with a long text that is made to be slow', () => {
    const before = Date.now();
    refused({ ...ZOE, email: `a@${'.'.repeat(500_000)} `, name: ' '.repeat(500_000) });
    expect(Date.now() - before).toBeLessThan(2_000);
  });
});

describe('[jurisdictions] where the person lives, as the letter will state it', () => {
  it('stops when the country or region belongs to another place', () => {
    expect(refused({ ...ZOE, country: 'United Kingdom', region: '' })).toEqual(['country']);
    const colorado = { ...ZOE, place: 'colorado', country: 'USA' };
    expect(refused({ ...colorado, region: 'Texas' })).toEqual(['region']);
    expect(refused({ ...colorado, region: 'Colorado' })).toEqual([]);
  });

  it('asks when it cannot tell', () => {
    const colorado = { ...ZOE, place: 'colorado', country: 'USA' };
    expect(check({ ...colorado, region: 'Marker County' })).toMatchObject({
      ok: true,
      unclear: 'region',
    });
    const elsewhere = { ...ZOE, place: 'other', country: 'Atlantis', region: '' };
    expect(check(elsewhere)).toMatchObject({ ok: true, unclear: 'country' });
  });
});

describe('[people] the same person', () => {
  it('has the same name and address, whatever the capitals', () => {
    expect(isSamePerson(ZOE, { name: 'ZOË EXAMPLE', email: 'Requests@Example.org' })).toBe(true);
    // The same letters, written in two ways.
    expect(isSamePerson(ZOE, { ...ZOE, name: 'Zoe\u0308 Example' })).toBe(true);
    expect(isSamePerson(ZOE, { ...ZOE, name: 'Zoe\u034f\u0308 Example' })).toBe(true);
    // Nobody sees that these are there.
    expect(isSamePerson(ZOE, { ...ZOE, name: '\ufeffZoë\u200b Exam\u00adple' })).toBe(true);
  });

  it.each([
    ['a joiner that keeps marks apart', '\u034f'],
    ['a choice between two forms of a character', '\ufe0f'],
    ['a letter that is only a gap', '\u3164'],
    ['a mark for the direction of writing', '\u200e'],
    ['a tag', '\u{e0041}'],
    ['a note in the text', '\ufff9'],
  ])('is the same with something that nobody can see: %s', (_what, unseen) => {
    for (const name of [
      `Zo${unseen}ë Example`,
      `Zoë Example ${unseen}`,
      `${unseen} Zoë Example`,
      `Zoë ${unseen} Example`,
    ]) {
      expect(isSamePerson(ZOE, { ...ZOE, name })).toBe(true);
      expect(isSamePerson({ ...ZOE, name }, ZOE)).toBe(true);
    }
    expect(isSamePerson(ZOE, { ...ZOE, name: `Zoë${unseen}Example` })).toBe(false);
  });

  it('is not somebody with only one of them', () => {
    expect(isSamePerson(ZOE, { ...ZOE, name: 'Zoe Example' })).toBe(false);
    expect(isSamePerson(ZOE, { ...ZOE, email: 'zoe@example.net' })).toBe(false);
  });
});
