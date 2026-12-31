import type { JobArguments } from '../jobs/job-arguments.js';
import type { ChosenCompanies, PrepareOptions } from '../ports/upstream.js';
import type { PersonSettings } from './person.js';

/**
 * The companies that may get a first letter. Read the person when the job runs, and not when somebody
 * asks for it: going back to fewer needs no yes and counts at once, also for a job that waits already.
 */
export const chosenCompanies = ({
  startingSet,
  workContacts,
}: Pick<PersonSettings, 'startingSet' | 'workContacts'>): ChosenCompanies => ({
  brokers: startingSet,
  workContacts,
});

/** What a `prepare` job writes. The job itself only has the limits. */
export const whatToPrepare = (
  person: Pick<PersonSettings, 'startingSet' | 'workContacts'>,
  { atMostLetters, atMostForms }: JobArguments,
): PrepareOptions => ({
  ...chosenCompanies(person),
  ...(atMostLetters === undefined ? {} : { letters: atMostLetters }),
  ...(atMostForms === undefined ? {} : { forms: atMostForms }),
});
