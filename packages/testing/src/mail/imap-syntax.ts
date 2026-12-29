/** A client request the server cannot act on. It is answered with BAD, never guessed at. */
export class ImapSyntaxError extends Error {}

export type ImapToken = string | readonly ImapToken[];

/** Splits a command into words and parenthesised lists. `BODY[...]` stays one word. */
export function parseTokens(text: string): ImapToken[] {
  let position = 0;

  function parseList(nested: boolean): ImapToken[] {
    const tokens: ImapToken[] = [];
    while (position < text.length) {
      const character = text.charAt(position);
      if (character === ' ') {
        position += 1;
      } else if (character === '(') {
        position += 1;
        tokens.push(parseList(true));
      } else if (character === ')') {
        if (!nested) throw new ImapSyntaxError('Unexpected )');
        position += 1;
        return tokens;
      } else {
        const pattern =
          character === '"' ? /"((?:[^"\\]|\\[^])*)"/y : /(?:[^\s()[\]]|\[[^\]]*\])+/y;
        pattern.lastIndex = position;
        const match = pattern.exec(text);
        if (match === null) throw new ImapSyntaxError('Cannot read the command');
        position = pattern.lastIndex;
        tokens.push(character === '"' ? (match[1] ?? '').replace(/\\([^])/g, '$1') : match[0]);
      }
    }
    if (nested) throw new ImapSyntaxError('Missing )');
    return tokens;
  }

  return parseList(false);
}

export function quote(text: string): string {
  return `"${text.replace(/["\\]/g, '\\$&')}"`;
}

export function word(token: ImapToken | undefined): string {
  if (typeof token !== 'string') throw new ImapSyntaxError('Expected a word');
  return token;
}

/** Tests whether a number is in a set such as `1,3:5,7:*`, where `*` is the largest in use. */
export function parseNumberSet(text: string, largest: number): (value: number) => boolean {
  if (!/^(?:\d+|\*)(?::(?:\d+|\*))?(?:,(?:\d+|\*)(?::(?:\d+|\*))?)*$/.test(text)) {
    throw new ImapSyntaxError('Expected a message set');
  }
  const ranges = text.split(',').map((part) => {
    const ends = part.split(':').map((end) => (end === '*' ? largest : Number(end)));
    return { from: Math.min(...ends), to: Math.max(...ends) };
  });
  return (value) => ranges.some(({ from, to }) => value >= from && value <= to);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Midnight UTC of a date written as `20-Dec-2026`. */
export function parseDay(text: string): number {
  const [, day, month = '', year] = /^(\d{1,2})-([a-z]{3})-(\d{4})$/i.exec(text) ?? [];
  const monthIndex = MONTHS.findIndex((name) => name.toLowerCase() === month.toLowerCase());
  if (monthIndex < 0) throw new ImapSyntaxError('Expected a date');
  return Date.UTC(Number(year), monthIndex, Number(day));
}

export function formatInternalDate(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = MONTHS[date.getUTCMonth()] ?? '';
  const time = date.toISOString().slice(11, 19);
  return `${day}-${month}-${String(date.getUTCFullYear())} ${time} +0000`;
}
