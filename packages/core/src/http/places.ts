import type { CompanyCounts } from '../places/company-counts.js';
import type { Country, Place, PlaceList, Region } from '../places/places.js';
import { route } from './route.js';

/** A place that a person can choose, with what the screen says about it. */
export interface PlaceAnswer {
  /** What `PersonProfile.place` holds. */
  readonly place: string;
  readonly name: string;
  readonly countries: Place['countries'];
  /** False for the places where letters cannot be written yet. The person can be saved all the same. */
  readonly hasLetters: boolean;
  /** Undefined while the law of the place has not started: then say nothing of it or of its regulator. */
  readonly law:
    | { readonly name: string; readonly regulator: string | null; readonly complain: string }
    | undefined;
  /** The usual wait before a reminder. It is no legal deadline. */
  readonly reminderAfterDays: number;
  readonly localCompanies: { readonly byEmail: number; readonly byForm: number };
  readonly companies: CompanyCounts;
}

export interface PlacesAnswer {
  readonly places: readonly PlaceAnswer[];
  readonly countries: readonly Country[];
  readonly regions: readonly Region[];
}

/** For `suggestPlace` and `checkProfile`, which work in the browser too. */
export const placeListOf = ({ places, countries, regions }: PlacesAnswer): PlaceList => ({
  places: places.map((given) => ({ key: given.place, countries: given.countries })),
  countries,
  regions,
});

export const placeRoutes = {
  places: route<PlacesAnswer>()({ method: 'GET', url: '/api/places', access: 'signed-in' }),
} as const;
