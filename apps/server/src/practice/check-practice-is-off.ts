import { ProblemError, describeError, type PracticeLook, type PracticeState } from '@unlisted/core';

const WHAT_TO_DO =
  'The troubleshooting page says under this code what to look at first, and when a backup is the way out';

/**
 * Refuses to start unless the database says that practice mode is off (#371). Call it right after the database
 * is open, before anything else is asked or changed there. This version has nothing with which somebody can
 * practise, so with practice mode on it would do for real what is only meant as practice.
 *
 * When nobody can tell whether it is on, it refuses too: then a letter could go that nobody wanted to send.
 */
export async function checkPracticeIsOff(practice: PracticeLook): Promise<void> {
  const state = await practice.read().catch((error: unknown) => {
    throw cannotTell(error);
  });
  if (state.is !== 'off') throw notOff(state);
}

function notOff({ is, since }: Exclude<PracticeState, { readonly is: 'off' }>): ProblemError {
  if (is === 'copy') {
    return new ProblemError(
      'PRACTICE-03',
      'DATABASE_URL names a copy that was made for practice mode, and not the real database. This ' +
        'start sent nothing. Put the address of the real database there, and start again',
    );
  }
  return new ProblemError(
    'PRACTICE-01',
    `Practice mode has been on since ${since.toISOString().slice(0, 10)}, and this version of Unlisted cannot ` +
      'practise. This start sent nothing. Start the version again that you used before, and switch practice mode ' +
      'off there',
  );
}

/** The words of any other error are not the app's own, so only its class and its code are kept. */
function cannotTell(error: unknown): ProblemError {
  const isOwn = error instanceof ProblemError;
  const reason = isOwn
    ? error.message
    : 'Unlisted cannot tell whether practice mode is on, because the database does not say it';
  return new ProblemError(
    'PRACTICE-02',
    `${reason}. So it does not start, and this start sent nothing. ${WHAT_TO_DO}`,
    isOwn ? error.origin : describeError(error),
  );
}
