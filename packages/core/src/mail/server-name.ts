const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LONGEST_NAME = 253;

/**
 * A server's name or IP address in the form that is stored: small letters, and no brackets around
 * an IPv6 address. Undefined when it is neither, or has a port, a user or a scheme with it.
 *
 * A number that is not a plain IPv4 address is refused, because programs do not agree on it. Python
 * takes "127.1", "2130706433" and "0177.0.0.1" for names, and the system then connects to 127.0.0.1.
 */
export function parseServerName(text: string): string | undefined {
  // Checked before the letters are made small, which turns some letters outside ASCII into ASCII.
  if (!/^[a-zA-Z0-9.:[\]-]+$/.test(text)) return undefined;
  const name = text.toLowerCase();
  const bracketed = /^\[(.*)\]$/.exec(name)?.[1];
  if (bracketed !== undefined || name.includes(':')) {
    const address = bracketed ?? name;
    return readIpv6(address) === undefined ? undefined : address;
  }
  const labels = name.split('.');
  if (name.length > LONGEST_NAME || !labels.every((label) => LABEL.test(label))) return undefined;
  const isNumber = /^(?:[0-9]+|0x[0-9a-f]*)$/.test(labels.at(-1) ?? '');
  return isNumber && !isIpv4(labels) ? undefined : name;
}

/**
 * Whether a name from `parseServerName` is this machine. Only the text decides: `localhost`, an
 * address that starts with 127, or `::1`. Any other name could lead anywhere, so it is never looked
 * up, and an IPv4 address inside an IPv6 one does not count.
 */
export function isSameMachine(host: string): boolean {
  if (host === 'localhost') return true;
  if (host.includes(':')) return readIpv6(host)?.join(':') === '0:0:0:0:0:0:0:1';
  const labels = host.split('.');
  return isIpv4(labels) && labels[0] === '127';
}

/** Four plain decimal numbers. A zero in front is refused, because some programs then read octal. */
export function isIpv4(labels: readonly string[]): boolean {
  return (
    labels.length === 4 &&
    labels.every((label) => /^(?:0|[1-9][0-9]{0,2})$/.test(label) && Number(label) <= 255)
  );
}

/** The eight groups of an IPv6 address. Undefined when it is none, or has an IPv4 address in it. */
export function readIpv6(address: string): readonly number[] | undefined {
  const [start = [], end, ...more] = address
    .split('::')
    .map((half) => (half === '' ? [] : half.split(':')));
  const missing = 8 - start.length - (end?.length ?? 0);
  if (more.length > 0 || (end === undefined ? missing !== 0 : missing < 1)) return undefined;
  const groups = [...start, ...Array<string>(missing).fill('0'), ...(end ?? [])];
  return groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))
    ? groups.map((group) => parseInt(group, 16))
    : undefined;
}
