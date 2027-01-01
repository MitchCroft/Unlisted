import type { AccountField } from './new-login.js';

/** What a person reads about an account that is made. No text here may take in a value that was typed. */

export const FIELD_NAMES: Readonly<Record<AccountField, string>> = {
  displayName: 'Name',
  email: 'Email address',
  password: 'Password',
};

export const PROBLEMS = {
  noName: 'Enter a name.',
  nameTooLong: 'This is too long. Shorten it.',
  hiddenCharacter: 'Remove the line break, tab or other hidden character.',
  noAddress: 'Enter one address and nothing else, such as name@example.org.',
  addressTaken: 'Somebody signs in with this address already.',
  addressOfService:
    'An account from the sign-in service has this address already. Whoever it belongs to signs in there.',
  passwordTooShort: 'Use at least 12 characters. A few words in a row are easy to remember.',
  passwordTooLong: 'Use no more than 256 characters.',
} as const;
