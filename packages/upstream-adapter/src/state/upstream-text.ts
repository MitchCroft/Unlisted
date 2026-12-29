/** Marks that turn the letters after them around. */
const TURNING = /[\u202a-\u202e\u2066-\u2069]/g;

/**
 * A text as upstream uses it. Whenever it loads the record, it takes these hidden characters out of
 * the letters that wait (`addresses.printable`). So the record can hold a text that is not the one it
 * sends. live-upstream.test.ts of the gateway compares the two.
 */
export function asUpstreamUses(text: string): string {
  // Changed in place, because one replacement at a time takes seconds for a text full of them.
  const units = Buffer.from(text.replace(TURNING, ''), 'utf16le');
  for (let at = 0; at < units.length; at += 2) {
    if (units[at + 1] === 0 && isControl(units[at])) units[at] = 0x20;
  }
  return units.toString('utf16le');
}

/** Every control character but a tab and a line break. */
const isControl = (unit = 0): boolean =>
  (unit < 0x20 && unit !== 0x09 && unit !== 0x0a) || (unit >= 0x7f && unit <= 0x9f);

/**
 * In characters, for a broker's name and address. The longest on upstream's list has 68. Each is given
 * with every request and letter of the broker, so a very long one would take all of the app's memory.
 */
export const LONGEST_NAME = 500;

/** The same for a broker's name, which upstream then also puts on one line. */
export function nameAsUpstreamUses(name: string): string {
  const used = asUpstreamUses(name);
  return used === name ? name : used.trim().split(/\s+/).join(' ');
}

/** Whether a person would see all of a text that has to fit on one line, such as an address. */
export const isShownWhole = (text: string): boolean => !/[\p{C}\p{Zl}\p{Zp}]/u.test(text);

/** A text with half a character in it cannot be sent, and would be shown as something else. */
export const isWhole = (text: string): boolean => !/\p{Cs}/u.test(text);
