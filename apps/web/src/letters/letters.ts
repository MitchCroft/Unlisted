import type { LetterName, PersonAnswer, WaitingLetterAnswer } from '@unlisted/core';
import { texts, type DidNotWorkText, type LetterKind } from './texts.js';

/** The kinds in the order of the list. The first letters come last, because there are the most of them. */
export const KINDS: readonly LetterKind[] = [
  'answer',
  'reminder',
  'final-notice',
  'other',
  'first-letter',
];

/** The name of a letter as the last part of an address, which takes only letters, digits, `-` and `_`. */
export const partOf = ({ ref, followUp }: LetterName): string =>
  (followUp === undefined ? ref : `${ref}--${followUp}`).replace(/[^\w-]/g, '_').slice(0, 100);

/** What a request names a letter with. Everything else of it stays out, because the server takes no more. */
export const nameOnly = ({ ref, followUp }: LetterName): LetterName => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});

export const asShown = (
  letter: LetterName & { readonly fingerprint: string },
): LetterName & { readonly fingerprint: string } => ({
  ...nameOnly(letter),
  fingerprint: letter.fingerprint,
});

/** What the letters tell about somebody, for the marks. */
export function toldBy(details: PersonAnswer['details']): readonly string[] {
  if (details === undefined) return [];
  const { name, email, otherEmails = [], city } = details;
  return [name, email, ...otherEmails, placeOf(details), city].filter(
    (text) => text !== undefined && text !== '',
  ) as readonly string[];
}

/** The place, as the letters say it. */
export const placeOf = ({ city, region, country }: NonNullable<PersonAnswer['details']>): string =>
  [city, region, country].filter((part) => part !== undefined && part !== '').join(', ');

/** What to say of a letter that somebody set aside or sent, and that still waits because it did not get done. */
export function didNotWorkText({
  didNotWork,
}: Pick<WaitingLetterAnswer, 'didNotWork'>): DidNotWorkText | undefined {
  // A newer server can have one that this page does not know.
  const known: Readonly<Record<string, DidNotWorkText>> = texts.didNotWork;
  return didNotWork === undefined || !Object.hasOwn(known, didNotWork)
    ? undefined
    : known[didNotWork];
}
