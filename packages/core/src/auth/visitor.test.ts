import { describe, expect, it } from 'vitest';
import { visitorOf } from './visitor.js';

describe('[sign-in-limits] one visitor', () => {
  it.each([
    ['192.0.2.1', '192.0.2.2'],
    ['192.0.2.1', '192.0.3.1'],
    // Two connections of one provider.
    ['2001:db8:1:100::1', '2001:db8:1:200::1'],
    ['2001:db8:1:ff::1', '2001:db8:1:100::1'],
    ['2001:db8:1::1', '2001:db8:2::1'],
    // As a server that listens for both kinds sees IPv4.
    ['::ffff:192.0.2.1', '::ffff:192.0.2.2'],
    ['::ffff:c000:201', '::ffff:c000:202'],
    ['192.0.2.1', '2001:db8::1'],
  ])('is not another one: %s and %s', (one, other) => {
    expect(visitorOf(one)).toBeDefined();
    expect(visitorOf(other)).toBeDefined();
    expect(visitorOf(one)).not.toBe(visitorOf(other));
  });

  it.each([
    // All that a home usually gets for itself.
    ['2001:db8:1:100::1', '2001:db8:1:1ff:ffff:ffff:ffff:ffff'],
    ['2001:db8:1::1', '2001:db8:1:ff::1'],
    ['2001:DB8:1::1', '2001:0db8:0001:0000:0000:0000:0000:0001'],
    ['fe80::1%eth0', 'fe80::1'],
    ['192.0.2.1', '::ffff:192.0.2.1'],
    ['192.0.2.1', '::FFFF:C000:0201'],
    ['192.0.2.1', '0:0:0:0:0:ffff:c000:201'],
  ])('is the same one: %s and %s', (one, other) => {
    expect(visitorOf(one)).toBeDefined();
    expect(visitorOf(other)).toBe(visitorOf(one));
  });

  it.each([undefined, '', 'unknown', '192.0.2', '192.0.2.256', '2001:db8:::1', '192.0.2.1:443'])(
    'is not known with %j',
    (address) => {
      expect(visitorOf(address)).toBeUndefined();
    },
  );

  it('takes no time for a very long text', () => {
    for (const part of ['%', ':', '::ffff:', '1.']) {
      expect(visitorOf(`:${part.repeat(200_000)}\n`)).toBeUndefined();
    }
  });
});
