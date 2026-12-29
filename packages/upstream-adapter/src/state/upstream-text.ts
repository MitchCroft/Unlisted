/** Marks that turn the letters after them around. */
const TURNING = /[\u202a-\u202e\u2066-\u2069]/g;
/** Every control character but a tab and a line break. */
const CONTROL = /(?![\t\n])\p{Cc}/gu;

/**
 * A text as upstream uses it. Whenever it loads the record, it takes these hidden characters out of
 * the letters that wait (`addresses.printable`). So the record can hold a text that is not the one it
 * sends. live-upstream.test.ts of the gateway compares the two.
 */
export const asUpstreamUses = (text: string): string =>
  text.replace(TURNING, '').replace(CONTROL, ' ');

/** The same for a broker's name, which upstream then also puts on one line. */
export function nameAsUpstreamUses(name: string): string {
  const used = asUpstreamUses(name);
  return used === name ? name : used.trim().split(/\s+/).join(' ');
}

/** Whether a person would see all of a text that has to fit on one line, such as an address. */
export const isShownWhole = (text: string): boolean => !/[\p{C}\p{Zl}\p{Zp}]/u.test(text);

/** A text with half a character in it cannot be sent, and would be shown as something else. */
export const isWhole = (text: string): boolean => !/\p{Cs}/u.test(text);
