import type { IdGenerator } from '../ports/id-generator.js';
import type { PlaceList } from '../places/places.js';
import type { PersonProfile } from '../ports/upstream.js';

/** Helpers for the tests of people. All data is synthetic. */

/** A short list: two whole countries, a state, the rest of its country, and any other. */
export const PLACES: PlaceList = {
  places: [
    { key: 'australia', countries: ['AU'] },
    { key: 'uk', countries: ['GB'] },
    { key: 'colorado', countries: ['US'] },
    { key: 'us_other', countries: ['US'] },
    { key: 'other', countries: 'any' },
  ],
  countries: [
    { code: 'AU', name: 'Australia', otherNames: [] },
    { code: 'GB', name: 'United Kingdom', otherNames: ['uk'] },
    { code: 'US', name: 'United States', otherNames: ['usa'] },
  ],
  regions: [
    { country: 'US', code: 'CO', name: 'Colorado', place: 'colorado' },
    { country: 'US', code: 'TX', name: 'Texas', place: 'us_other' },
  ],
};

/** Everything there is, already tidy. */
export const ZOE = {
  name: 'Zoë Example',
  email: 'requests@example.org',
  otherEmails: ['zoe@example.net', 'zoe.example@example.com'],
  replyOnly: true,
  city: 'Hobart',
  region: 'Tasmania',
  country: 'Australia',
  place: 'australia',
} as const satisfies PersonProfile;

export const BEN: PersonProfile = {
  name: 'Ben Example',
  email: 'ben@example.org',
  city: 'Leeds',
  country: 'United Kingdom',
  place: 'uk',
};

/** Ids that a person's folder may have as its name, always the same ones in the same order. */
export class SequentialUuids implements IdGenerator {
  private count = 0;

  newId(): string {
    this.count += 1;
    return `0c6d3b1e-5f0a-4b7e-9d53-${String(this.count).padStart(12, '0')}`;
  }
}
