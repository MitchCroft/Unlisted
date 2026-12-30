import { describe, expect, it } from 'vitest';
import { countMoreCompanies, type CompanyCounts } from './company-counts.js';

const UK: CompanyCounts = { peopleSearch: 44, all: 751, allWithWorkContacts: 759 };
/** One of the four places where all brokers are nobody. */
const CHINA: CompanyCounts = { peopleSearch: 0, all: 0, allWithWorkContacts: 8 };

const FEWEST = { startingSet: 'people-search', workContacts: false } as const;
const FEWEST_AND_SELLERS = { startingSet: 'people-search', workContacts: true } as const;
const ALL = { startingSet: 'all', workContacts: false } as const;
const ALL_AND_SELLERS = { startingSet: 'all', workContacts: true } as const;

describe('[onboarding] how many more companies a change of the two choices adds', () => {
  it.each([
    ['nothing changes', FEWEST, FEWEST, 0, 0],
    ['sellers are chosen, with people-search sites', FEWEST, FEWEST_AND_SELLERS, 0, 0],
    ['all brokers are chosen', FEWEST, ALL, 707, 0],
    ['both are chosen at once', FEWEST, ALL_AND_SELLERS, 715, 8],

    ['sellers are left out again', FEWEST_AND_SELLERS, FEWEST, 0, 0],
    ['nothing changes, with sellers', FEWEST_AND_SELLERS, FEWEST_AND_SELLERS, 0, 0],
    ['all brokers come and sellers go', FEWEST_AND_SELLERS, ALL, 707, 0],
    [
      'all brokers are chosen where sellers are already',
      FEWEST_AND_SELLERS,
      ALL_AND_SELLERS,
      715,
      8,
    ],

    ['it goes back to people-search sites', ALL, FEWEST, 0, 0],
    ['sellers come and all brokers go', ALL, FEWEST_AND_SELLERS, 0, 0],
    ['nothing changes, with all brokers', ALL, ALL, 0, 0],
    ['sellers are chosen, with all brokers', ALL, ALL_AND_SELLERS, 8, 8],

    ['both go back', ALL_AND_SELLERS, FEWEST, 0, 0],
    [
      'it goes back to people-search sites, with sellers',
      ALL_AND_SELLERS,
      FEWEST_AND_SELLERS,
      0,
      0,
    ],
    ['sellers are left out, with all brokers', ALL_AND_SELLERS, ALL, 0, 0],
    ['nothing changes, with the most', ALL_AND_SELLERS, ALL_AND_SELLERS, 0, 0],
  ])('%s', (_what, now, wanted, inTheUk, inChina) => {
    expect(countMoreCompanies(UK, now, wanted)).toBe(inTheUk);
    expect(countMoreCompanies(CHINA, now, wanted)).toBe(inChina);
  });

  it('takes a choice that is not named as it is now', () => {
    expect(countMoreCompanies(UK, FEWEST, { startingSet: 'all' })).toBe(707);
    expect(countMoreCompanies(UK, FEWEST_AND_SELLERS, { startingSet: 'all' })).toBe(715);
    expect(countMoreCompanies(UK, FEWEST, { workContacts: true })).toBe(0);
    expect(countMoreCompanies(UK, ALL, { workContacts: true })).toBe(8);
    expect(countMoreCompanies(UK, ALL_AND_SELLERS, { startingSet: 'people-search' })).toBe(0);
    expect(countMoreCompanies(UK, ALL, {})).toBe(0);
  });
});
