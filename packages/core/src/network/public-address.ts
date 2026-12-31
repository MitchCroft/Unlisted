import { readIpv4, readIpv6 } from './ip-address.js';

// What the lists below are made from: the IANA IPv4 and IPv6 special-purpose address registries, as the
// standard library of Python 3.13.18 repeats them (2026), and RFC 9637 and RFC 9780 for the newest entries.
// A later entry matters only inside the ranges that count as public here. When one comes, add a row.

type Block = readonly [first: string, bits: number, what: string];

/** Inside 1.0.0.0 to 223.255.255.255, where machines on the internet have their address. */
const NOT_PUBLIC_IPV4: readonly Block[] = [
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'shared by the customers of a provider'],
  ['127.0.0.0', 8, 'this machine'],
  ['169.254.0.0', 16, 'link-local, and the metadata of cloud machines'],
  ['168.63.129.16', 32, 'what Azure offers to its own machines'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'for protocols'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.31.196.0', 24, 'for name servers that answer nothing (AS112)'],
  ['192.52.193.0', 24, 'relays for multicast'],
  ['192.88.99.0', 24, 'relays for 6to4, no longer used'],
  ['192.168.0.0', 16, 'private'],
  ['192.175.48.0', 24, 'for name servers that answer nothing (AS112)'],
  ['198.18.0.0', 15, 'measurements'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
];

/** Inside 2000::/3, the only part of IPv6 that has addresses on the internet. */
const NOT_PUBLIC_IPV6: readonly Block[] = [
  // Teredo (IPv4 inside), benchmarks, ORCHID and others. No mail server has one of these.
  ['2001::', 23, 'for protocols'],
  ['2001:db8::', 32, 'documentation'],
  // An IPv4 address is inside, and a relay that nobody knows would pass it on.
  ['2002::', 16, '6to4'],
  ['2620:4f:8000::', 48, 'for name servers that answer nothing (AS112)'],
  ['3fff::', 20, 'documentation'],
];

/** NAT64: the network passes it on to the IPv4 address in the last 32 bits. */
const NAT64: Block = ['64:ff9b::', 96, 'NAT64'];

/**
 * Whether this is an address of a machine on the internet, by what is known to be one. Everything else is
 * not: an address of a private network, of this machine or for a special use, one of a part that nobody
 * uses yet, and any text that is not a plain IP address. Only the text decides, so nothing is looked up.
 *
 * An IPv4 address inside an IPv6 one counts only for NAT64, where a machine without IPv4 needs it. Every
 * other way to write one is refused, whatever address it is.
 */
export function isPublicAddress(address: string): boolean {
  const ipv4 = readIpv4(address);
  if (ipv4 !== undefined) return isPublicIpv4(ipv4);
  const ipv6 = readIpv6(address.toLowerCase());
  if (ipv6 === undefined) return false;
  if (isIn(ipv6, 16, NAT64)) {
    return isPublicIpv4(ipv6.slice(6).flatMap((group) => [group >> 8, group & 0xff]));
  }
  const isInUse = ((ipv6[0] ?? 0) & 0xe000) === 0x2000;
  return isInUse && !NOT_PUBLIC_IPV6.some((block) => isIn(ipv6, 16, block));
}

function isPublicIpv4(numbers: readonly number[]): boolean {
  const [first = 0] = numbers;
  // 0 is for no address, 224 and up for multicast and for nobody.
  return first > 0 && first < 224 && !NOT_PUBLIC_IPV4.some((block) => isIn(numbers, 8, block));
}

/** Whether the first bits are those of the block. Each part of the address has `size` bits. */
function isIn(address: readonly number[], size: 8 | 16, [first, bits]: Block): boolean {
  const start = (size === 8 ? readIpv4(first) : readIpv6(first)) ?? [];
  return address.every((part, at) => {
    const rest = Math.max(0, size - Math.max(0, bits - at * size));
    return part >> rest === (start[at] ?? -1) >> rest;
  });
}
