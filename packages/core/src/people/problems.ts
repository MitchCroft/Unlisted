import type { PersonProfile } from '../ports/upstream.js';
import type { PersonSettings } from './person.js';

export type PersonField = keyof PersonProfile | keyof PersonSettings | 'profile' | 'consent';

export interface PersonProblem {
  readonly field: PersonField;
  /** For the person: names the field and says what to do, and never repeats what was typed. */
  readonly message: string;
}
