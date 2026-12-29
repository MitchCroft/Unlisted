import type { PersonProfile } from '../ports/upstream.js';
import type { PlaceList } from '../places/places.js';
import type { PersonProblem } from './problems.js';

export type ProfileCheck =
  | {
      readonly ok: true;
      readonly profile: PersonProfile;
      /** The app cannot tell whether the place fits the address: ask the person before saving. */
      readonly unclear: 'country' | 'region' | undefined;
    }
  | { readonly ok: false; readonly problems: readonly PersonProblem[] };

export function checkProfile(_input: unknown, _places: PlaceList): ProfileCheck {
  return { ok: false, problems: [] };
}

export function isSamePerson(
  _some: Pick<PersonProfile, 'name' | 'email'>,
  _other: Pick<PersonProfile, 'name' | 'email'>,
): boolean {
  return false;
}
