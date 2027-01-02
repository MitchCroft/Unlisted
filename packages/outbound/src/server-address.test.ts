import { describe, expect, it } from 'vitest';
import { readServerAddress } from './server-address.js';

describe('[outbound-urls] the address of a server that somebody typed', () => {
  it.each([
    [' https://ntfy.example.org/ ', 'https://ntfy.example.org'],
    ['HTTPS://Ntfy.Example.org:443', 'https://ntfy.example.org'],
    ['http://192.168.1.20:8080', 'http://192.168.1.20:8080'],
    // Other ways to write this computer.
    ['https://127.1', 'https://127.0.0.1'],
    ['https://2130706433', 'https://127.0.0.1'],
    ['https://[0:0:0:0:0:0:0:1]:8443', 'https://[::1]:8443'],
  ])('is always written in one way: %s', (typed, address) => {
    expect(readServerAddress(typed)).toBe(address);
  });

  it.each([
    '',
    'ntfy.example.org',
    'ftp://ntfy.example.org',
    'https://ntfy.example.org/topic',
    'https://ntfy.example.org?topic',
    'https://ntfy.example.org#topic',
    'https://zoe:password@ntfy.example.org',
    'https://ntfy.example.org\\@other.example.org',
    'https://ntfy.example.org:99999',
    'https://ntfy .example.org',
    `https://${'a'.repeat(300)}.example.org`,
  ])('is refused with anything beside it: %j', (typed) => {
    expect(readServerAddress(typed)).toBeUndefined();
  });
});
