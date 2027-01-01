import type { JobArguments } from '../jobs/job-arguments.js';
import type { RequestRef } from '../ids.js';
import type { ChosenCompanies, PrepareOptions } from '../ports/upstream.js';
import type { KeptBack } from '../requests/kept-back.js';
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

/** Whether somebody went back to fewer, also when another choice adds some at the same time. */
export const areFewerCompanies = (now: ChosenCompanies, before: ChosenCompanies): boolean =>
  (now.brokers !== 'all' && before.brokers === 'all') || (!now.workContacts && before.workContacts);

/**
 * What a `prepare` job writes. The job itself only has the limits. `mayHaveGone` comes from the sends
 * before it, `remindersWait` from the last look for replies, and `keptBack` from what the person set aside:
 * see `PrepareOptions`.
 */
export const whatToPrepare = (
  person: Pick<PersonSettings, 'startingSet' | 'workContacts'>,
  { atMostLetters, atMostForms }: JobArguments,
  mayHaveGone: readonly RequestRef[],
  remindersWait: boolean,
  keptBack: KeptBack,
): PrepareOptions => ({
  ...chosenCompanies(person),
  mayHaveGone,
  keptBack,
  ...(atMostLetters === undefined ? {} : { letters: atMostLetters }),
  ...(atMostForms === undefined ? {} : { forms: atMostForms }),
  ...(remindersWait ? { withoutReminders: true } : {}),
});
