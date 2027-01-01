import { describe, expect, it } from 'vitest';
import { domainsIn } from './links.js';

describe('[untrusted-text] [security] the domains of the links in what a company wrote', () => {
  it.each([
    ['nothing to open', []],
    ['See https://example.org/a?b=1, and (http://EXAMPLE.org/c).', ['example.org']],
    [
      'our form (https://forms.example.net/x) or www.example.com.',
      ['forms.example.net', 'www.example.com'],
    ],
    // What stands before the "@" is a name to sign in with, and not where the link leads.
    ['https://your-bank.example.org@evil.example.net/login', ['evil.example.net']],
    ['https://evil.example.net\\@your-bank.example.org/', ['evil.example.net']],
    // A letter that only looks like one of ours.
    ['https://ex\u0430mple.org/', ['xn--exmple-4nf.org']],
    ['https://192.0.2.7:8443/a', ['192.0.2.7']],
    ['https:// and http://', []],
  ])('finds in "%s"', (text, domains) => {
    expect(domainsIn(text)).toEqual({ domains, hasUncertain: false });
  });

  it.each([
    ['\u201chttps://a.example.org\u201d', ['a.example.org']],
    [
      '\u201ehttps://a.example.org\u201c, \u00abhttps://b.example.org\u00bb',
      ['a.example.org', 'b.example.org'],
    ],
    ['\u2018www.a.example.org\u2019s page', ['www.a.example.org']],
    [
      'https://a.example.org(Imprint) or https://b.example.org[1]',
      ['a.example.org', 'b.example.org'],
    ],
    ['(see https://a.example.org).', ['a.example.org']],
    ['https://a.example.org,https://b.example.org/x,y', ['a.example.org', 'b.example.org']],
    ['www.a.example.org|www.b.example.org|Imprint', ['www.a.example.org', 'www.b.example.org']],
    ['https://a.example.org/x|https://b.example.org/y', ['a.example.org', 'b.example.org']],
    ['https://a.example.org:8443\u2026', ['a.example.org']],
    ['https://[2001:db8::1]:8443/a', ['[2001:db8::1]']],
    // Only the first one is where this leads.
    ['https://a.example.org/?to=https://b.example.net/', ['a.example.org']],
  ])('ends an address where a person would, in "%s"', (text, domains) => {
    expect(domainsIn(text)).toEqual({ domains, hasUncertain: false });
  });

  it.each([
    // A browser takes all of it for one name, which ends with the other server.
    ['https://bank.example.org,evil.example.net/login', []],
    ['https://bank.example.org\u201d.evil.example.net/', []],
    ['https://bank.example.org(evil.example.net', []],
    ['https://bank.example.org,x@evil.example.net/', []],
    ['https://bank.example.org|x@evil.example.net/', []],
    ['https://bank.example.org.(\u3002net', []],
    ['https://bank.example.org,evil%2enet/', []],
    // A browser leaves these out, or takes them for other letters.
    ['https://bank.example.co\u200bm/', []],
    ['https://bank.example.co\u2122/', []],
    ['https://bank.example.org:imprint', []],
    ['www.a.example.org,www.b.example.org', ['www.b.example.org']],
  ])('names no server as certain where nobody can tell, in "%s"', (text, domains) => {
    expect(domainsIn(text)).toEqual({ domains, hasUncertain: true });
  });

  it('is quick with a text that somebody made to hold it up', () => {
    const before = performance.now();
    domainsIn('https://'.repeat(12_500));
    domainsIn(`https://${'a.'.repeat(50_000)}`);
    domainsIn('https://a,'.repeat(10_000));
    domainsIn(`https://a${'.,'.repeat(950)} `.repeat(50));
    domainsIn(`https://${'@'.repeat(1900)} `.repeat(50));
    expect(performance.now() - before).toBeLessThan(2000);
  });
});
