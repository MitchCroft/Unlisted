import type { MailTest } from '../ports/credential-repository.js';
import type { MailProblem } from '../ports/upstream.js';
import { isMailProblem } from '../problems/mail-problems.js';

/**
 * What is kept of the last test of a mailbox. `refused` is how often the mail server refused the password
 * since it was entered or last worked. It outlives a change of the folders, and goes with the password.
 */
export type MailTestResult = { readonly refused: number } & (
  | { readonly state: 'never' }
  | { readonly state: 'passed' }
  | {
      readonly state: 'failed';
      readonly about: 'sending' | 'reading';
      readonly problem: MailProblem;
      /** Their places in the list of the settings, and never a name: names are the person's. */
      readonly mailboxesNotFound?: readonly number[];
    }
);

/**
 * After so many, the app does not try this password again, and asks for a new one. Mail providers close an
 * account after some more.
 */
export const MOST_REFUSED = 2;

export const NOT_TESTED: MailTestResult = { state: 'never', refused: 0 };

/** The result is text for the database, which knows nothing about it. */
export const storeMailTest = (result: MailTestResult, at: Date): MailTest => ({
  at,
  result: JSON.stringify(result),
});

/** What cannot be read is no test: then the person tests again. */
export function readMailTest(stored: MailTest | undefined): MailTestResult {
  if (stored === undefined) return NOT_TESTED;
  const given = parse(stored.result);
  const { state, refused, about, problem, mailboxesNotFound } = given;
  if (!isIndex(refused)) return NOT_TESTED;
  if (state === 'passed' || state === 'never') return { state, refused };
  if (state !== 'failed' || (about !== 'sending' && about !== 'reading')) return NOT_TESTED;
  if (!isMailProblem(problem)) return NOT_TESTED;
  const notFound = Array.isArray(mailboxesNotFound) ? mailboxesNotFound.filter(isIndex) : [];
  return {
    state,
    refused,
    about,
    problem,
    ...(notFound.length === 0 ? {} : { mailboxesNotFound: notFound }),
  };
}

function parse(text: string): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
}

const isIndex = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
