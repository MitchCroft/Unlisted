import { readIpv4, readIpv6 } from '../network/ip-address.js';

/**
 * What counts as one visitor for the limits: an IPv4 address, or the first 56 bits of an IPv6 one. Undefined
 * when it is no address.
 *
 * With IPv6, a connection has very many addresses. A home usually gets all that begin with the same 56 bits,
 * so with a smaller part one home would count as up to 256 visitors. Some get 48 bits, and still do. To
 * count by those would put up to 65,536 homes together, where a provider gives each of them less.
 */
export function visitorOf(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  // A server that listens for both kinds sees an IPv4 address inside an IPv6 one.
  const text = address.toLowerCase().replace(/^::ffff:(?=[0-9]+\.)/, '');
  if (!text.includes(':')) return readIpv4(text) === undefined ? undefined : text;
  // The part after % names an interface of this machine.
  const [plain = ''] = text.split('%', 1);
  const groups = readIpv6(plain);
  if (groups === undefined) return undefined;
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:65535') {
    return groups
      .slice(6)
      .flatMap((group) => [group >> 8, group & 0xff])
      .join('.');
  }
  const [first = 0, second = 0, third = 0, fourth = 0] = groups;
  return [first, second, third, fourth & 0xff00].map((group) => group.toString(16)).join(':');
}
