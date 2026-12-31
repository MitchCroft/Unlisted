import type { WaitingLetter } from '../ports/upstream.js';

/**
 * Postgres refuses to store the character with the number 0 and half of a pair of characters, both of
 * which a mail can hold. What stands in their place is what a browser shows for them.
 */
export function storable<Text extends string | undefined>(text: Text): Text;
export function storable(text: string | undefined): string | undefined {
  return text?.replaceAll('\0', '\uFFFD').replace(/\p{Surrogate}/gu, '\uFFFD');
}

/** A letter as it is stored and shown. Upstream's record can hold characters that this one does not. */
export const storedLetter = (letter: WaitingLetter): WaitingLetter => ({
  ref: letter.ref,
  ...(letter.followUp === undefined ? {} : { followUp: letter.followUp }),
  kind: letter.kind,
  brokerName: storable(letter.brokerName),
  to: storable(letter.to),
  subject: storable(letter.subject),
  text: storable(letter.text),
  byHandOnly: letter.byHandOnly,
});

/** The same text for the same values, in whatever order the fields are. */
export const stableText = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))
      : part,
  );
