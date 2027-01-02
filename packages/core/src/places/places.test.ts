import { describe, expect, it } from 'vitest';
import { checkPlace, suggestPlace, type PlaceList } from './places.js';

/** A short list with every kind of place: a state, the rest of a country, a group, and any other. */
const list: PlaceList = {
  places: [
    { key: 'colorado', countries: ['US'] },
    { key: 'texas', countries: ['US'] },
    { key: 'montana', countries: ['US'] },
    { key: 'us_other', countries: ['US'] },
    { key: 'quebec', countries: ['CA'] },
    { key: 'canada_other', countries: ['CA'] },
    { key: 'eu', countries: ['BE', 'BG', 'ES', 'LU'] },
    { key: 'spain', countries: ['ES'] },
    { key: 'uk', countries: ['GB'] },
    { key: 'australia', countries: ['AU'] },
    { key: 'brazil', countries: ['BR'] },
    { key: 'mexico', countries: ['MX'] },
    { key: 'panama', countries: ['PA'] },
    { key: 'uruguay', countries: ['UY'] },
    { key: 'hong_kong', countries: ['HK'] },
    { key: 'china', countries: ['CN'] },
    { key: 'other', countries: 'any' },
  ],
  countries: [
    { code: 'US', name: 'United States', otherNames: ['usa'] },
    { code: 'CA', name: 'Canada', otherNames: ['can'] },
    { code: 'BE', name: 'Belgium', otherNames: [] },
    { code: 'BG', name: 'Bulgaria', otherNames: [] },
    { code: 'ES', name: 'Spain', otherNames: ['espana'] },
    { code: 'LU', name: 'Luxembourg', otherNames: [] },
    { code: 'GB', name: 'United Kingdom', otherNames: ['uk', 'england', 'wales'] },
    { code: 'AU', name: 'Australia', otherNames: [] },
    { code: 'BR', name: 'Brazil', otherNames: ['brasil'] },
    { code: 'MX', name: 'Mexico', otherNames: [] },
    { code: 'PA', name: 'Panama', otherNames: [] },
    { code: 'UY', name: 'Uruguay', otherNames: [] },
    { code: 'HK', name: 'Hong Kong', otherNames: ['hk', 'hongkongchina', '香港'] },
    { code: 'CN', name: 'Mainland China', otherNames: ['china'] },
    { code: 'NA', name: 'Namibia', otherNames: [] },
    { code: 'GE', name: 'Georgia', otherNames: [] },
    { code: 'KE', name: 'Kenya', otherNames: [] },
  ],
  regions: [
    { country: 'US', code: 'CO', name: 'Colorado', place: 'colorado' },
    { country: 'US', code: 'TX', name: 'Texas', place: 'texas' },
    { country: 'US', code: 'DC', name: 'District of Columbia', place: 'us_other' },
    { country: 'US', code: 'WA', name: 'Washington', place: 'us_other' },
    { country: 'US', code: 'FL', name: 'Florida', place: 'us_other' },
    { country: 'US', code: 'GA', name: 'Georgia', place: 'us_other' },
    { country: 'US', code: 'MT', name: 'Montana', place: 'montana' },
    { country: 'US', code: 'OH', name: 'Ohio', place: 'us_other' },
    { country: 'CA', code: 'QC', name: 'Quebec', place: 'quebec' },
  ],
};

const check = (place: string, country: string, region = ''): ReturnType<typeof checkPlace> =>
  checkPlace(list, { place, country, region });

describe('[jurisdictions] a place that the rest of the address contradicts stops', () => {
  it.each([
    ['colorado', 'Canada', '', 'country-elsewhere', null],
    ['australia', 'Hong Kong', '', 'country-elsewhere', 'hong_kong'],
    ['australia', 'Kowloon, Hong Kong', '', 'country-elsewhere', 'hong_kong'],
    ['australia', '香港', '', 'country-elsewhere', 'hong_kong'],
    ['eu', 'UK', '', 'country-elsewhere', 'uk'],
    ['spain', 'Belgium', '', 'country-elsewhere', 'eu'],
    ['australia', 'Kenya', '', 'country-elsewhere', 'other'],
    ['uk', 'United States', 'TX', 'country-elsewhere', 'texas'],
    ['colorado', 'United States', 'Texas', 'region-elsewhere', 'texas'],
    ['colorado', 'United States', 'tx', 'region-elsewhere', 'texas'],
    ['colorado', 'United States', 'Austin, Texas, USA', 'region-elsewhere', 'texas'],
    ['colorado', 'United States', 'Ohio', 'region-elsewhere', 'us_other'],
    ['us_other', 'United States', 'Colorado', 'region-elsewhere', 'colorado'],
    // As in ISO 3166-2, and some forms on the web.
    ['us_other', 'United States', 'US-CO', 'region-elsewhere', 'colorado'],
    ['canada_other', 'Canada', 'Québec', 'region-elsewhere', 'quebec'],
    ['australia', 'Australia', 'Hong Kong', 'region-elsewhere', null],
    ['australia', 'Australia', 'Kowloon, Hong Kong', 'region-elsewhere', null],
    ['eu', 'Bulgaria', 'Montana', 'region-elsewhere', null],
    ['australia', 'Australia', 'Texas', 'region-elsewhere', null],
    ['colorado', 'United States', 'El Paso, TX 79901', 'region-elsewhere', 'texas'],
    ['canada_other', 'Canada', 'Montréal QC H2X 1Y4', 'region-elsewhere', 'quebec'],
  ])('%s with country "%s" and region "%s"', (place, country, region, reason, suggested) => {
    expect(check(place, country, region)).toEqual({ outcome: 'stop', reason, suggested });
  });

  it('stops when "anywhere else" is chosen for a country that has a place of its own', () => {
    expect(check('other', 'Australia')).toEqual({
      outcome: 'stop',
      reason: 'country-elsewhere',
      suggested: 'australia',
    });
  });

  // Upstream refuses both, so suggesting the one for the other would send the person in a circle.
  it.each([
    ['hong_kong', 'country-elsewhere'],
    ['china', 'region-elsewhere'],
  ])('suggests nothing for %s when no place fits the address as it is written', (place, reason) => {
    expect(check(place, 'China', 'Hong Kong')).toEqual({
      outcome: 'stop',
      reason,
      suggested: null,
    });
  });

  it('stops without a country, because the letter would not say where the person lives', () => {
    expect(check('australia', ' ')).toEqual({
      outcome: 'stop',
      reason: 'country-missing',
      suggested: null,
    });
  });

  it('stops for a place that is not on the list', () => {
    expect(check('atlantis', 'Australia')).toEqual({
      outcome: 'stop',
      reason: 'place-unknown',
      suggested: 'australia',
    });
  });

  it('stops for a contradicting region even when the country is unclear', () => {
    expect(check('colorado', 'Somewhere', 'Texas')).toMatchObject({ outcome: 'stop' });
  });
});

describe('[jurisdictions] an unclear address asks the person to confirm', () => {
  it.each([
    ['a country nobody recognises', 'australia', 'Down under', '', 'country-unclear'],
    ['"N/A", which is not Namibia', 'other', 'N/A', '', 'country-unclear'],
    ['two countries at once', 'australia', 'Australia / Kenya', '', 'country-unclear'],
    [
      'a region that is no known state',
      'colorado',
      'United States',
      'Front Range',
      'region-unclear',
    ],
    ['a country in place of a state', 'colorado', 'United States', 'USA', 'region-unclear'],
    ['a region of Quebec by its own name', 'quebec', 'Canada', 'Estrie', 'region-unclear'],
    [
      'another place inside a longer name',
      'australia',
      'Australia',
      'Kowloon Hong Kong',
      'region-unclear',
    ],
    ['the same with an accent', 'australia', 'Australia', 'Kowloon Hóng Kong', 'region-unclear'],
    [
      'a small word that is also a code',
      'colorado',
      'United States',
      'living in co',
      'region-unclear',
    ],
    ['a town named after a state', 'australia', 'Australia', 'Texas, Queensland', 'region-unclear'],
    ['a state that is no place on the list', 'uruguay', 'Uruguay', 'Florida', 'region-unclear'],
    ['a country that is no place on the list', 'australia', 'Australia', 'Kenya', 'region-unclear'],
    [
      'a province that shares a name with a state',
      'eu',
      'Bulgaria',
      'Montana Province',
      'region-unclear',
    ],
    ['the code of another country', 'brazil', 'Brazil', 'PA', 'region-unclear'],
  ])('%s', (_what, place, country, region, reason) => {
    expect(check(place, country, region)).toEqual({ outcome: 'confirm', reason });
  });
});

describe('[jurisdictions] an address that fits its place goes on', () => {
  it.each([
    ['colorado', 'United States', 'Colorado'],
    ['colorado', 'usa', 'co'],
    ['colorado', 'usa', 'US-CO'],
    ['colorado', 'United States', 'Denver, CO'],
    ['colorado', 'United States', ''],
    ['colorado', 'United States', 'Denver CO 80202-1234'],
    ['us_other', 'United States', 'Washington DC'],
    ['us_other', 'United States', 'Seattle WA'],
    ['us_other', 'United States', 'Georgia'],
    ['quebec', 'Canada', 'QC'],
    ['canada_other', 'Canada', 'Ontario'],
    ['eu', 'Spain', 'Madrid'],
    ['spain', 'España', 'Madrid'],
    ['eu', 'Belgium', 'Luxembourg'],
    ['uk', 'England', 'Wales'],
    ['australia', 'Australia', 'New South Wales'],
    ['australia', 'Australia', 'South Australia'],
    ['australia', 'AU', 'WA'],
    ['australia', 'Australia', 'N/A'],
    ['other', 'NA', ''],
    ['hong_kong', 'Hong Kong, China', 'Kowloon'],
    ['other', 'Kenya', 'Nairobi'],
    ['other', 'Georgia', 'Georgia'],
  ])('%s with country "%s" and region "%s"', (place, country, region) => {
    expect(check(place, country, region)).toEqual({ outcome: 'ok' });
  });
});

describe('[jurisdictions] the place is suggested from the country', () => {
  it.each([
    ['Australia', '', 'australia', ['australia']],
    ['Belgium', '', 'eu', ['eu']],
    ['Kenya', '', 'other', ['other']],
    ['United States', 'Texas', 'texas', ['colorado', 'texas', 'montana', 'us_other']],
    ['United States', 'Cleveland, Ohio', 'us_other', ['colorado', 'texas', 'montana', 'us_other']],
    ['United States', '', null, ['colorado', 'texas', 'montana', 'us_other']],
    ['Canada', 'Quebec', 'quebec', ['quebec', 'canada_other']],
    ['Canada', 'Ontario', null, ['quebec', 'canada_other']],
    ['Nowhere', '', null, []],
    ['', '', null, []],
  ])('"%s" with region "%s" gives %s', (country, region, place, options) => {
    expect(suggestPlace(list, { country, region })).toEqual({ place, options });
  });

  it('prefers a country of its own over its group, and accepts the other choice', () => {
    expect(suggestPlace(list, { country: 'Spain', region: '' })).toEqual({
      place: 'spain',
      options: ['eu', 'spain'],
    });
    expect(check('spain', 'Spain')).toEqual({ outcome: 'ok' });
    expect(check('eu', 'Spain')).toEqual({ outcome: 'ok' });
  });
});
