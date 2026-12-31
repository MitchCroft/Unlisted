import type { PersonProfile, PlaceAnswer, PlacesAnswer, PlaceList } from '@unlisted/core';
import { placeListOf } from '@unlisted/core';
import type { JurisdictionExport } from '@unlisted/upstream-adapter';

type Known = Pick<JurisdictionExport, 'places' | 'countries' | 'regions'>;

/** Where a person can live, as far as the pinned upstream version knows. */
export class KnownPlaces {
  /** For the pages, which check what somebody types with it as well. */
  readonly answer: PlacesAnswer;
  /** For `checkProfile`. */
  readonly list: PlaceList;
  private readonly byKey: ReadonlyMap<string, PlaceAnswer>;
  private readonly regulators: ReadonlyMap<string, string | null>;
  private readonly lawNames: ReadonlyMap<string, string>;

  constructor({ places, countries, regions }: Known) {
    this.answer = { places: places.map(toAnswer), countries, regions };
    this.list = placeListOf(this.answer);
    this.byKey = new Map(this.answer.places.map((place) => [place.place, place]));
    this.regulators = new Map(places.map(({ law, regulator }) => [law, regulator]));
    this.lawNames = new Map(places.map(({ law, lawName }) => [law, lawName]));
  }

  /** Undefined without details, and for a place that upstream does not have any more. */
  of(details: Pick<PersonProfile, 'place'> | undefined): PlaceAnswer | undefined {
    return details && this.byKey.get(details.place);
  }

  /** Whom to complain to under a law that a request cites. */
  readonly regulatorOf = (law: string): string | null => this.regulators.get(law) ?? null;

  /** The law that a request cites, by its name. Undefined for one that is not among the places any more. */
  readonly lawNameOf = (law: string): string | undefined => this.lawNames.get(law);
}

const toAnswer = ({
  key,
  name,
  countries,
  letter,
  law,
  lawInEffect,
  lawName,
  regulator,
  regulatorRoute,
  deadlineDays,
  localBrokers,
  companies,
}: JurisdictionExport['places'][number]): PlaceAnswer => ({
  place: key,
  name,
  countries,
  hasLetters: letter !== 'none',
  // Until the law of a place has started, no letter cites it, and its regulator takes no complaint.
  law: law === lawInEffect ? { name: lawName, regulator, complain: regulatorRoute } : undefined,
  reminderAfterDays: deadlineDays,
  localCompanies: { byEmail: localBrokers.email, byForm: localBrokers.form },
  companies,
});
