/**
 * Characters that nobody sees, or that turn around the ones after them: control and format characters, and
 * some letters that look like nothing. `read_replies.py` has the same rule.
 */
const UNSEEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\u{34f}|\u{115f}|\u{1160}|\u{17b4}|\u{17b5}|\u{180b}|\u{180c}|\u{180d}|\u{180f}|\u{3164}|\u{ffa0}|[\u{e0100}-\u{e01ef}]/gu;
/** Of those, a new line, a tab, the two that join letters in some scripts, and signs that can be seen. */
const STAY = new Set(
  '\n\t\u{200c}\u{200d}\u{600}\u{601}\u{602}\u{603}\u{604}\u{605}\u{6dd}\u{70f}\u{890}\u{891}\u{8e2}',
);

export const seen = (text: string): string =>
  text
    .replace(/\p{Surrogate}/gu, '\ufffd')
    .replace(UNSEEN, (letter) => (STAY.has(letter) ? letter : ''));

/** No honest mail has a longer sender or subject. */
const MOST_LINE = 1_000;
export const oneLine = (text: string): string => start(seen(text).replace(/\s+/g, ' '), MOST_LINE);

/** Not half of a character that JavaScript has in two. */
export const start = (text: string, most: number): string =>
  text.length > most ? text.slice(0, most).replace(/[\ud800-\udbff]$/, '') : text;
