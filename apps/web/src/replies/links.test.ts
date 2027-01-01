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
    expect(domainsIn(text)).toEqual(domains);
  });

  it('is quick with a text that somebody made to hold it up', () => {
    const before = performance.now();
    domainsIn('https://'.repeat(12_500));
    domainsIn(`https://${'a.'.repeat(50_000)}`);
    expect(performance.now() - before).toBeLessThan(2000);
  });
});
