import { readIpv4, readIpv6 } from '../network/ip-address.js';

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
  return isNumber && readIpv4(name) === undefined ? undefined : name;
}

/**
 * Whether a name from `parseServerName` is this machine. Only the text decides: `localhost`, an
 * address that starts with 127, or `::1`. Any other name could lead anywhere, so it is never looked
 * up, and an IPv4 address inside an IPv6 one does not count.
 */
export function isSameMachine(host: string): boolean {
  if (host === 'localhost') return true;
  if (host.includes(':')) return readIpv6(host)?.join(':') === '0:0:0:0:0:0:0:1';
  return readIpv4(host)?.[0] === 127;
}
