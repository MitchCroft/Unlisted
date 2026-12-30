import type { PersonSettings } from '../people/person.js';

/**
 * How many companies the first letters and forms go to for a person in one place, for each choice of
 * brokers. With people-search sites only, sellers of work contact details add nobody.
 */
export interface CompanyCounts {
  readonly peopleSearch: number;
  /** All brokers, without the sellers of work contact details. */
  readonly all: number;
  readonly allWithWorkContacts: number;
}

type Choices = Pick<PersonSettings, 'startingSet' | 'workContacts'>;

/**
 * How many more companies get the name and address when the choices of `now` change to the wanted ones.
 * Pass the whole change, also a choice that goes back to fewer: each one counts together with the other.
 */
export function countMoreCompanies(
  counts: CompanyCounts,
  now: Choices,
  wanted: Partial<Choices>,
): number {
  return Math.max(0, countCompanies(counts, { ...now, ...wanted }) - countCompanies(counts, now));
}

function countCompanies(counts: CompanyCounts, { startingSet, workContacts }: Choices): number {
  if (startingSet === 'people-search') return counts.peopleSearch;
  return workContacts ? counts.allWithWorkContacts : counts.all;
}
