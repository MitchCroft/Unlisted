import { describe, expect, it } from 'vitest';
import { SERVICE_OUTCOMES, outcomeOfService, pageAfterService } from './signing-in.js';

describe('[oidc-login] the word with which a browser comes back', () => {
  it.each(SERVICE_OUTCOMES)('is read as it was written: %s', (outcome) => {
    const page = new URL(pageAfterService(outcome), 'https://unlisted.example.org');
    // Nobody is signed in, and only this app is at that address.
    expect([page.origin, page.pathname]).toEqual(['https://unlisted.example.org', '/']);
    expect(outcomeOfService(page.search)).toBe(outcome);
  });

  it.each(['', '?service=', '?service=made-up', '?service=constructor', '?other=denied'])(
    'is none in %j, which anybody can write into a link',
    (search) => {
      expect(outcomeOfService(search)).toBeUndefined();
    },
  );
});
