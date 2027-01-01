import type { Secret } from '../credentials/secret.js';
import { loginNameOf } from './login-name.js';
import { FIELD_NAMES, PROBLEMS } from './strings.js';

/** What somebody typed to make an account with a password. */
export interface NewLogin {
  readonly displayName: string;
  readonly email: string;
  readonly password: Secret;
}

export type AccountField = keyof NewLogin;

export interface AccountProblem {
  readonly field: AccountField;
  /** For the person: names the field and says what to do, and never repeats what was typed. */
  readonly message: string;
}

/**
 * Length is what makes a password hard to guess. Rules about capitals and digits only lead people to the
 * same few patterns, so there are none.
 */
const SHORTEST_PASSWORD = 12;
const LONGEST_PASSWORD = 256;
export const LONGEST_NAME = 200;

export const accountProblem = (
  field: AccountField,
  what: keyof typeof PROBLEMS,
): AccountProblem => ({ field, message: `${FIELD_NAMES[field]}: ${PROBLEMS[what]}` });

/** Counted as the hasher sees them. A letter outside the first 65,536 is one, not two. */
const lengthOf = (typed: string): number => Array.from(typed.normalize('NFKC')).length;

/** Longer than the password of any account. */
export function isTooLong(password: Secret): boolean {
  const typed = password.reveal();
  // Before anything reads the text, so that a very long one takes no time.
  return typed.length > 2 * LONGEST_PASSWORD || lengthOf(typed) > LONGEST_PASSWORD;
}

export function passwordProblems(password: Secret): readonly AccountProblem[] {
  if (isTooLong(password)) return [accountProblem('password', 'passwordTooLong')];
  const isTooShort = lengthOf(password.reveal()) < SHORTEST_PASSWORD;
  return isTooShort ? [accountProblem('password', 'passwordTooShort')] : [];
}

export type CheckedLogin =
  | {
      readonly ok: true;
      readonly displayName: string;
      readonly email: string;
      readonly loginName: string;
    }
  | { readonly ok: false; readonly problems: readonly AccountProblem[] };

export function checkNewLogin({ displayName, email, password }: NewLogin): CheckedLogin {
  const problems: AccountProblem[] = [];
  const name = displayName.trim();
  if (name.length > LONGEST_NAME) problems.push(accountProblem('displayName', 'nameTooLong'));
  else if (name === '') problems.push(accountProblem('displayName', 'noName'));
  else if (/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(name)) {
    problems.push(accountProblem('displayName', 'hiddenCharacter'));
  }
  const loginName = loginNameOf(email);
  if (loginName === undefined) problems.push(accountProblem('email', 'noAddress'));
  problems.push(...passwordProblems(password));
  if (loginName === undefined || problems.length > 0) return { ok: false, problems };
  return { ok: true, displayName: name, email: email.trim(), loginName };
}
