import { describe, expect, it } from 'vitest';
import { isPublicAddress } from './public-address.js';

/** The first and the last address of each range, and what is right beside it. */
const NOT_PUBLIC = {
  'no address': ['0.0.0.0', '0.255.255.255', '::', '0:0:0:0:0:0:0:0'],
  'this machine': ['127.0.0.1', '127.255.255.255', '::1', '0:0:0:0:0:0:0:1'],
  'a private network': [
    '10.0.0.0',
    '10.255.255.255',
    '172.16.0.0',
    '172.31.255.255',
    '192.168.0.0',
    '192.168.255.255',
    'fc00::',
    'fd12:3456:789a::1',
    'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    'fec0::1',
  ],
  'this link': ['169.254.0.0', '169.254.255.255', 'fe80::1', 'febf::1', 'fe80::1%eth0'],
  'the metadata of a cloud machine': [
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    '192.0.0.192',
    '168.63.129.16',
    'fd00:ec2::254',
    'fd20:ce::254',
  ],
  'the customers of a provider': ['100.64.0.0', '100.127.255.255'],
  'many machines': ['224.0.0.0', '239.255.255.255', 'ff00::', 'ff02::1', 'ff0e::1'],
  'nobody yet': [
    '240.0.0.0',
    '255.255.255.254',
    '255.255.255.255',
    '1fff:ffff::1',
    '4000::1',
    '5f00::1',
    '100::1',
    '100:0:0:1::1',
    '200::1',
  ],
  documentation: [
    '192.0.2.0',
    '192.0.2.255',
    '198.51.100.7',
    '203.0.113.255',
    '2001:db8::1',
    '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff',
    '3fff::1',
    '3fff:fff:ffff::1',
  ],
  'measurements and protocols': [
    '192.0.0.0',
    '192.0.0.255',
    '192.31.196.1',
    '192.52.193.1',
    '192.88.99.1',
    '192.175.48.1',
    '198.18.0.0',
    '198.19.255.255',
    '2001:2::1',
    '2001:20::1',
    '2001:1ff:ffff::1',
    '2620:4f:8000::1',
  ],
} as const;

/** One IPv4 address in the ways that IPv6 has for it. 7f00:1 is 127.0.0.1, 808:808 is 8.8.8.8. */
const IPV4_INSIDE = {
  mapped: ['::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:808:808', '::ffff:8.8.8.8'],
  compatible: ['::7f00:1', '::127.0.0.1', '::808:808'],
  translated: ['::ffff:0:7f00:1', '::ffff:0:808:808'],
  'in NAT64': [
    '64:ff9b::7f00:1',
    '64:ff9b::a00:1',
    '64:ff9b::a9fe:a9fe',
    '64:ff9b::c0a8:101',
    '64:ff9b::127.0.0.1',
    '64:ff9b:0:0:0:0:c0a8:101',
  ],
  'in the NAT64 of one network': ['64:ff9b:1::808:808', '64:ff9b:1::a00:1'],
  'in 6to4': ['2002:7f00:1::1', '2002:a00:1::1', '2002:808:808::1'],
  'in Teredo': ['2001:0:7f00:1::1', '2001::808:808'],
} as const;

const ODD_WAYS = [
  '127.1',
  '127.0.1',
  '2130706433',
  '0x7f000001',
  '0x7f.0.0.1',
  '0177.0.0.1',
  '127.0.0.01',
  '8.8.8.08',
  '8.8.8.8.',
  ' 8.8.8.8',
  '8.8.8.8 ',
  '8.8.8.8\n',
  '8.8.8.256',
  '8.8.8',
  '8.8.8.8.8',
  '+8.8.8.8',
  '８.8.8.8',
  '8.8.8.8:993',
  '[2606:4700::1111]',
  '2606:4700::1111%1',
  '2606:4700:::1111',
  '2606:4700::1111::1',
  '2606:4700::11111',
  '2606:4700:1111',
  '',
  'localhost',
  'smtp.example.org',
] as const;

const PUBLIC = [
  '1.0.0.0',
  '1.1.1.1',
  '8.8.8.8',
  '9.255.255.255',
  '11.0.0.0',
  '100.63.255.255',
  '100.128.0.0',
  '126.255.255.255',
  '128.0.0.0',
  '168.63.129.15',
  '168.63.129.17',
  '169.253.255.255',
  '169.255.0.0',
  '172.15.255.255',
  '172.32.0.0',
  '191.255.255.255',
  '192.0.1.0',
  '192.0.3.0',
  '192.167.255.255',
  '192.169.0.0',
  '198.17.255.255',
  '198.20.0.0',
  '198.51.99.255',
  '203.0.114.0',
  '223.255.255.255',
  '2000::1',
  '2001:200::1',
  '2001:4860:4860::8888',
  '2001:db7:ffff::1',
  '2001:db9::1',
  '2003::1',
  '2606:4700:4700::1111',
  '2606:4700:4700:0:0:0:0:1111',
  '2606:4700:4700::ABCD',
  '2A00:1450::1',
  '3ffe:ffff::1',
  '3fff:1000::1',
  '64:ff9b::808:808',
] as const;

const rows = (table: Readonly<Record<string, readonly string[]>>): [string, string][] =>
  Object.entries(table).flatMap(([what, all]) =>
    all.map((address): [string, string] => [address, what]),
  );

describe('[outbound-urls] which addresses are on the internet', () => {
  it.each(rows(NOT_PUBLIC))('is not %s, for %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(rows(IPV4_INSIDE))('is not %s, an IPv4 address inside, %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(ODD_WAYS)('is not %j, which is no plain address', (text) => {
    expect(isPublicAddress(text)).toBe(false);
  });

  it.each(PUBLIC)('is %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});
