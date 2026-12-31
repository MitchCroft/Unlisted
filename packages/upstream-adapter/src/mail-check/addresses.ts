/** A server that takes none of so many most likely takes nobody. Each one more is a name told to it. */
const MOST_ASKED_ABOUT = 5;

const ATOM = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LOCAL_PART = new RegExp(`^${ATOM}(?:\\.${ATOM})*$`, 'i');
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Whether every mail server can take this address as it is. Upstream can send to more: to one with an
 * "ö", for example, where the mail server knows how. An answer about such an address can mean only that it
 * does not. Nothing else than a plain one goes into a command, so no address can hold a second command.
 */
export function isPlainAddress(address: string): boolean {
  if (address.length > 254) return false;
  const [local = '', domain = '', ...more] = address.split('@');
  const labels = domain.split('.');
  return (
    more.length === 0 &&
    local.length <= 64 &&
    LOCAL_PART.test(local) &&
    labels.length > 1 &&
    labels.every((label) => LABEL.test(label))
  );
}

/** Whom to ask the mail server about: the first few different ones, and how many had to be left out. */
export function whomToAskAbout(addresses: readonly string[]): {
  readonly to: readonly string[];
  readonly leftOut: number;
} {
  const different = new Map<string, string>();
  for (const address of addresses) {
    const name = address.toLowerCase();
    if (!different.has(name)) different.set(name, address);
  }
  const plain = [...different.values()].filter(isPlainAddress);
  return {
    to: plain.slice(0, MOST_ASKED_ABOUT),
    leftOut: different.size - plain.length,
  };
}
