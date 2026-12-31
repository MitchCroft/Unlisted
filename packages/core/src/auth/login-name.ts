/** The longest address that mail servers pass on (RFC 5321). */
const LONGEST = 254;
/** No space, nothing invisible, and nothing that would stand between two addresses. */
const PART = /^[^\s@,;<>()"\p{C}\p{DI}]+$/u;

/**
 * The email address that somebody typed, in the one form in which it is stored and looked for. So it does
 * not matter if they write it with capitals or with a space after it, and nobody can have an account that
 * looks the same but for those. Undefined when it is no address, and so nobody signs in with it.
 */
export function loginNameOf(typed: string): string | undefined {
  // Before anything reads the text, so that a very long one takes no time.
  if (typed.length > LONGEST) return undefined;
  const address = typed.trim().normalize('NFC').toLowerCase();
  const [name = '', domain = '', ...more] = address.split('@');
  const labels = domain.split('.');
  const isAddress =
    more.length === 0 &&
    PART.test(name) &&
    labels.length > 1 &&
    labels.every((label) => PART.test(label));
  return isAddress ? address : undefined;
}
