import { describe, expect, it } from 'vitest';
import { isPlainAddress, whomToAskAbout } from './addresses.js';

describe('[failure-contract] an address that a mail server can be asked about', () => {
  it.each([
    'privacy@broker.example.org',
    "o'brien+opt-out.2@sub-domain.example.org",
    'a@b.example',
    `${'a'.repeat(64)}@example.org`,
  ])('is a plain one: %s', (address) => {
    expect(isPlainAddress(address)).toBe(true);
  });

  it.each([
    ['a letter that not every mail server takes', 'datenschütz@example.org'],
    ['such a letter in the domain', 'privacy@bücher.example.org'],
    ['a letter that only looks plain', 'privаcy@example.org'],
    ['a line break, which would begin a new command', 'a@example.org>\r\nDATA'],
    ['a line break at the end', 'a@example.org\n'],
    ['a space', 'a b@example.org'],
    ['a quote', '"a b"@example.org'],
    ['a name around it', 'A <a@example.org>'],
    ['two in one', 'a@example.org,b@example.org'],
    ['a number in place of a domain', 'a@[127.0.0.1]'],
    ['a domain without a dot', 'a@localhost'],
    ['no domain', 'a@'],
    ['two dots in a row', 'a..b@example.org'],
    ['a dash at the end of a name', 'a@b-.example.org'],
    ['too many letters before the @', `${'a'.repeat(65)}@example.org`],
    [
      'too many letters',
      `a@${'b'.repeat(60)}.${'b'.repeat(60)}.${'b'.repeat(60)}.${'b'.repeat(60)}.example.org`,
    ],
    ['nothing', ''],
  ])('is no one with %s', (_, address) => {
    expect(isPlainAddress(address)).toBe(false);
  });

  it('is found quickly also in a long text', () => {
    const began = performance.now();
    for (const text of [
      'a'.repeat(200_000),
      `${'a.'.repeat(100_000)}@`,
      `a@${'a-'.repeat(100_000)}`,
    ]) {
      expect(isPlainAddress(text)).toBe(false);
    }
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe('[failure-contract] whom the mail server is asked about', () => {
  const address = (number: number): string => `privacy@broker-${String(number)}.example.org`;

  it('are the first five, in the order that letters go', () => {
    const all = Array.from({ length: 8 }, (_, at) => address(at));
    expect(whomToAskAbout(all)).toEqual({ to: all.slice(0, 5), leftOut: 0 });
  });

  it('are each one once, also when several letters go to it or it is written in another way', () => {
    const [first, second] = [address(1), address(2)];
    expect(whomToAskAbout([first, first, 'privacy@BROKER-1.example.org', second])).toEqual({
      to: [first, second],
      leftOut: 0,
    });
  });

  it('are the next ones in place of those with special characters, which are counted once each', () => {
    const plain = Array.from({ length: 6 }, (_, at) => address(at));
    const odd = ['datenschütz@example.org', 'büro@example.org', 'datenschütz@example.org'];
    expect(whomToAskAbout([...odd, ...plain])).toEqual({ to: plain.slice(0, 5), leftOut: 2 });
    expect(whomToAskAbout(odd)).toEqual({ to: [], leftOut: 2 });
  });
});
