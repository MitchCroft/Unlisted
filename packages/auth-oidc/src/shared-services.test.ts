import { Secret } from '@unlisted/core';
import { FakeNameLookup, FakeTimers, FakeTokenGenerator } from '@unlisted/testing';
import { refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { Configuration, type ServerMetadata } from 'openid-client';
import { describe, expect, it, vi } from 'vitest';
import { OidcSignIn } from './oidc-sign-in.js';

// The library makes its exceptions only for two names on the internet, which no test may connect to. So this
// stands in for what it returns for them.
const discovered = vi.hoisted((): { metadata: ServerMetadata } => ({ metadata: { issuer: '' } }));
vi.mock('openid-client', async (original) => ({
  ...(await original<object>()),
  discovery: () => Promise.resolve(new Configuration(discovered.metadata, 'unlisted-client')),
}));

describe('[oidc-login] a service that is one address for the users of many customers', () => {
  const startAt = (issuer: string, named: string): Promise<unknown> => {
    discovered.metadata = { issuer: named, authorization_endpoint: `${named}/authorize` };
    return new OidcSignIn(
      {
        issuer,
        clientId: 'unlisted-client',
        clientSecret: new Secret('secret'),
        redirectUri: 'https://unlisted.example.org/auth/oidc/callback',
        signedOutUri: 'https://unlisted.example.org/signed-out',
      },
      { names: new FakeNameLookup(), timers: new FakeTimers(), tokens: new FakeTokenGenerator() },
    ).startLogin();
  };

  it('is refused, although the library lets it call itself by another address', async () => {
    const work = startAt(
      'https://login.microsoftonline.com/common/v2.0',
      'https://login.microsoftonline.com/{tenantid}/v2.0',
    );
    expect((await refusalOf(work)).problem).toBe('another-issuer');
  });

  it('is accepted at the address that is for one customer', async () => {
    const own = 'https://login.microsoftonline.com/0c6d3b1e/v2.0';
    expect(await startAt(own, own)).toMatchObject({
      redirectUrl: expect.stringContaining(own) as unknown,
    });
  });
});
