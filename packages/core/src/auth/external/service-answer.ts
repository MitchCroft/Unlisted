import type { ExternalIdentity } from '../../ports/auth-provider.js';
import type { ServiceAddress } from '../../ports/service-account-repository.js';
import { loginNameOf } from '../login-name.js';
import { LONGEST_NAME } from '../new-login.js';

/** What the app can use of what the service says about somebody. Groups are another matter. */
export interface CheckedPerson {
  readonly subject: string;
  readonly address: ServiceAddress;
  /** The address in the form of `loginNameOf`. */
  readonly loginName: string;
  readonly displayName: string;
}

/** The longest that the standard allows (OpenID Connect Core, section 2). */
const LONGEST_SUBJECT = 255;
/**
 * Postgres stores no zero byte. Half a character is stored as another one, and then two people could be the
 * same to the app.
 */
const NOT_IN_A_SUBJECT = /[\p{Cc}\p{Cs}]/u;

/** All of it is text from outside. Only the proof that it comes from the service was looked at so far. */
export function checkPerson(
  said: ExternalIdentity,
): CheckedPerson | 'subject-unusable' | 'address-unusable' {
  const { subject, emailVerified } = said;
  // Never made to fit, because somebody else could have what comes out.
  if (subject === '' || subject.length > LONGEST_SUBJECT || NOT_IN_A_SUBJECT.test(subject)) {
    return 'subject-unusable';
  }
  const loginName = loginNameOf(said.email);
  if (loginName === undefined) return 'address-unusable';
  const email = said.email.trim();
  return {
    subject,
    address: { email, isVerified: emailVerified },
    loginName,
    displayName: nameIn(said.displayName) || email,
  };
}

/** On one line, without anything that nobody sees or that turns the text around, and not too long. */
const nameIn = (said: string): string =>
  said
    // Before anything reads the text, so that a very long one takes no time.
    .slice(0, 10 * LONGEST_NAME)
    .replace(/\s/gu, ' ')
    .replace(/[\p{C}\p{DI}]/gu, '')
    .replace(/ +/gu, ' ')
    .trim()
    .slice(0, LONGEST_NAME)
    // The cut can go through a character.
    .replace(/\p{Cs}/gu, '')
    .trim();
