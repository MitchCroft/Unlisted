/**
 * What two texts have in common when they say the same: a mail program, a phone and a scan break lines in
 * other places.
 */
export const wordsOf = (text: string): string =>
  text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

export const isSameText = (one: string, other: string): boolean => wordsOf(one) === wordsOf(other);

/** The requests that a text names, each once. They can be somebody else's. */
export const refsNamedIn = (text: string): readonly string[] => [
  ...new Set(text.toLowerCase().match(/req-[0-9a-f]{8}/g)),
];
