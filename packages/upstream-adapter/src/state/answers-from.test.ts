import { describe, expect, it } from 'vitest';
import { answersFromReader, PLATFORMS } from './answers-from.js';

const of = (broker: unknown) => answersFromReader({ brokers: { alpha: broker } })('alpha');
const own = (broker: unknown) => of(broker)?.ownDomains;

describe('[replies] whose mail counts as an answer of a company', () => {
  it('is that of its mail domain, of its pages and of the services for such requests', () => {
    const alpha = of({
      email: ' Privacy@Alpha.Example.org ',
      website: 'https://www.alpha.example.net/privacy; alpha.example.com',
      rights_url: 'http://rights.alpha.example.net/form?x=1',
    });
    expect(alpha?.address).toBe('privacy@alpha.example.org');
    expect(alpha?.domains).toEqual([
      'alpha.example.org',
      'alpha.example.net',
      'alpha.example.com',
      'rights.alpha.example.net',
      ...PLATFORMS,
    ]);
    // Without the services, which write for many companies.
    expect(alpha?.ownDomains).toEqual([
      'alpha.example.org',
      'alpha.example.net',
      'alpha.example.com',
      'rights.alpha.example.net',
    ]);
  });

  it('is not that of a place where anybody can have an address or a page', () => {
    expect(
      own({
        // In two parts, because it could be the address of somebody.
        email: ['alpha.privacy', 'gmail.com'].join('@'),
        website: 'https://sites.google.com/view/alpha',
        rights_url: 'https://alpha.my.onetrust.com/form https://submit.termly.io/alpha',
      }),
    ).toEqual([]);
  });

  it.each([
    ['no company', undefined],
    ['no address', { website: 'https://alpha.example.org' }],
    ['an address without a domain', { email: 'privacy' }],
    ['more than one address', { email: 'a@alpha.example.org; b@alpha.example.net' }],
    ['a domain with odd letters', { email: 'a@alph\u0430.example.org' }],
    ['an address that is no text', { email: ['a@alpha.example.org'] }],
  ])('is unknown with %s', (_what, broker) => {
    expect(of(broker)).toBeUndefined();
  });

  it('leaves out a page that is no web address', () => {
    expect(
      own({ email: 'a@alpha.example.org', website: 'by letter, http://, 10.0.0.1', rights_url: 7 }),
    ).toEqual(['alpha.example.org']);
  });
});
