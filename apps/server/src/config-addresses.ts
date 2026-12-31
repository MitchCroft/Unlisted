import { isIP } from 'node:net';

/**
 * An IP address. An IPv4 address inside an IPv6 one, such as `::ffff:172.20.0.2`, is that IPv4
 * address: a server that listens on `::` sees people who come over IPv4 like that.
 */
export interface IpAddress {
  /** The one way in which the app writes it, so that nobody has two addresses. */
  readonly text: string;
  /** Its 128 binary digits. An IPv4 address has those of its IPv6 form. */
  readonly bits: string;
}

/** The first and all later addresses that start with the same binary digits. */
export interface AddressRange {
  /** For example `10.0.0.0/24`, or only the address if it is a single one. */
  readonly text: string;
  readonly start: string;
}

/** What the IPv6 form of every IPv4 address starts with, `::ffff:`. */
const IPV4 = '0'.repeat(80) + '1'.repeat(16);
/** Every address below `224.0.0.0`. The rest is for multicast or reserved, so no visitor has it. */
const VISITORS_IPV4 = [`${IPV4}0`, `${IPV4}10`, `${IPV4}110`];
/** Every public address, `2000::/3`. */
const VISITORS_IPV6 = ['001'];

/**
 * Undefined if the text is anything but one whole address. `node:net` decides, which refuses the short
 * and octal forms that some libraries take, such as `127.1`. The name of an interface after a percent
 * sign is left out.
 */
export function parseAddress(text: string): IpAddress | undefined {
  const version = isIP(text);
  if (version === 0) return undefined;
  const [address = ''] = text.split('%', 1);
  if (version === 4) return { text: address, bits: IPV4 + toBits(address.split('.'), 10, 8) };

  // The standard form: small letters, no zeros in front, and no IPv4 notation.
  const standard = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [start = [], end = []] = standard
    .split('::')
    .map((half) => (half === '' ? [] : half.split(':')));
  const zeros = Array<string>(8 - start.length - end.length).fill('0');
  const bits = toBits([...start, ...zeros, ...end], 16, 16);
  return { text: bits.startsWith(IPV4) ? toIpv4(bits) : standard, bits };
}

/** An address, or a range such as `10.0.0.0/24`. Otherwise says what is wrong with it. */
export function parseRange(text: string): AddressRange | 'not a range' | 'not its first address' {
  const [written = '', length, ...more] = text.split('/');
  const address = parseAddress(written);
  // An interface has a meaning only for a single address, and the app compares none.
  if (address === undefined || written.includes('%') || more.length > 0) return 'not a range';
  if (length === undefined) return { text: address.text, start: address.bits };

  const longest = isIP(written) === 4 ? 32 : 128;
  if (!/^(?:0|[1-9][0-9]{0,2})$/.test(length) || Number(length) > longest) return 'not a range';
  const fixed = 128 - longest + Number(length);
  if (address.bits.includes('1', fixed)) return 'not its first address';
  const shown = address.bits.startsWith(IPV4) ? fixed - IPV4.length : fixed;
  return {
    text: fixed === 128 ? address.text : `${address.text}/${String(shown)}`,
    start: address.bits.slice(0, fixed),
  };
}

export function isInRanges(address: IpAddress, ranges: readonly AddressRange[]): boolean {
  return ranges.some((range) => address.bits.startsWith(range.start));
}

/** Whether the ranges together hold every address that a visitor can have over IPv4 or over IPv6. */
export function coverEverybody(ranges: readonly AddressRange[]): boolean {
  return [VISITORS_IPV4, VISITORS_IPV6].some((starts) =>
    starts.every((start) => holdAll(ranges, start)),
  );
}

/** Whether the ranges together hold every address that starts with these binary digits. */
function holdAll(ranges: readonly AddressRange[], start: string): boolean {
  if (ranges.some((range) => start.startsWith(range.start))) return true;
  // Only a smaller range can hold a part of them. Without this the search would not end.
  if (!ranges.some((range) => range.start.startsWith(start))) return false;
  return holdAll(ranges, `${start}0`) && holdAll(ranges, `${start}1`);
}

function toBits(numbers: readonly string[], base: number, size: number): string {
  return numbers.map((number) => parseInt(number, base).toString(2).padStart(size, '0')).join('');
}

function toIpv4(bits: string): string {
  return [96, 104, 112, 120].map((at) => parseInt(bits.slice(at, at + 8), 2)).join('.');
}
