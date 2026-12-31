import { PASSWORD_PROBLEMS } from './strings.js';

export interface MailPasswordProblem {
  readonly field: 'password';
  /** For the person: says what to do, and tells nothing about the password that was typed. */
  readonly message: string;
}

/** Never holds the password: its problems can be shown beside those of `checkMailSettings`. */
export type MailPasswordCheck =
  { readonly ok: true } | { readonly ok: false; readonly problems: readonly MailPasswordProblem[] };

/**
 * Far more than any mail provider takes. The system gives a program at most 128 KiB in one variable, and a
 * job with more than that does not start (docs/research/upstream-findings.md).
 */
export const MOST_PASSWORD_CHARACTERS = 1000;

/**
 * Checks a mailbox password from a request. Save it exactly as it was typed: a space at either end
 * is part of it.
 *
 * Upstream can log in only with ASCII, and a job refuses control characters. An empty password is
 * refused too, because upstream takes it for none at all. Whether the mail server accepts the
 * password shows only when the mailbox is tested.
 */
export function checkMailPassword(input: unknown): MailPasswordCheck {
  if (typeof input !== 'string' || input === '') return refuse('noPassword');
  if (input.length > MOST_PASSWORD_CHARACTERS) return refuse('passwordTooLong');
  // One answer for every such character, so that it does not tell what is in the password.
  return /^[ -~]+$/.test(input) ? { ok: true } : refuse('passwordCharacters');
}

function refuse(problem: keyof typeof PASSWORD_PROBLEMS): MailPasswordCheck {
  return {
    ok: false,
    problems: [{ field: 'password', message: `Password: ${PASSWORD_PROBLEMS[problem]}` }],
  };
}
