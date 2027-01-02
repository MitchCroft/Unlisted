import { Secret } from '@unlisted/core';
import { FakeNameLookup, FakeTimers, FakeTokenGenerator } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { OidcSettingsError, type OidcSettings } from './oidc-settings.js';
import { OidcSignIn } from './oidc-sign-in.js';

const RIGHT: OidcSettings = {
  issuer: 'https://sign-in.example.org/application/o/unlisted/',
  clientId: 'unlisted-client',
  clientSecret: new Secret('secret'),
  redirectUri: 'https://unlisted.example.org/auth/oidc/callback',
  signedOutUri: 'https://unlisted.example.org/signed-out',
};
const names = new FakeNameLookup();
const make = (changes: Partial<OidcSettings> = {}): OidcSignIn =>
  new OidcSignIn(
    { ...RIGHT, ...changes },
    { names, timers: new FakeTimers(), tokens: new FakeTokenGenerator() },
  );
const errorOf = (changes: Partial<OidcSettings>): unknown => {
  try {
    make(changes);
    return undefined;
  } catch (error) {
    return error;
  }
};

describe('[oidc-login] the settings of the service', () => {
  it('are checked without asking anybody', () => {
    expect(make().kind).toBe('service');
    expect(make({ issuer: 'http://sign-in.example.org', allowHttp: true }).kind).toBe('service');
    expect(names.asked).toEqual([]);
  });

  it.each<[string, Partial<OidcSettings>, keyof OidcSettings]>([
    ['no address', { issuer: 'sign-in' }, 'issuer'],
    ['an address that is not encrypted', { issuer: 'http://sign-in.example.org' }, 'issuer'],
    ['another kind of address', { issuer: 'ftp://marker.example.org', allowHttp: true }, 'issuer'],
    ['a password in the address', { issuer: 'https://ada:marker@example.org' }, 'issuer'],
    ['a name in the address', { issuer: 'https://marker@example.org' }, 'issuer'],
    ['a query', { issuer: 'https://sign-in.example.org/?marker' }, 'issuer'],
    ['an empty query', { issuer: 'https://sign-in.example.org/?' }, 'issuer'],
    ['a part of a page', { issuer: 'https://sign-in.example.org/#marker' }, 'issuer'],
    [
      // That is the address of its description, and not its own.
      'the address of the description',
      { issuer: `${RIGHT.issuer}.well-known/openid-configuration` },
      'issuer',
    ],
    ['no client id', { clientId: '' }, 'clientId'],
    ['no return address', { redirectUri: '/auth/oidc/callback' }, 'redirectUri'],
    ['a return address with a query', { redirectUri: `${RIGHT.redirectUri}?a=b` }, 'redirectUri'],
    ['a return address for no browser', { redirectUri: 'marker:callback' }, 'redirectUri'],
    ['no way back after signing out', { signedOutUri: '/signed-out' }, 'signedOutUri'],
    ['a way back with a query', { signedOutUri: `${RIGHT.signedOutUri}?marker` }, 'signedOutUri'],
    ['a scope with a space', { scopes: ['openid marker'] }, 'scopes'],
    ['an empty name of a field', { claims: { groups: '' } }, 'claims'],
  ])('cannot have %s', (_what, changes, setting) => {
    const error = errorOf(changes);
    expect(error).toBeInstanceOf(OidcSettingsError);
    expect((error as OidcSettingsError).setting).toBe(setting);
    expect(String(error)).not.toMatch(/marker|ada/);
  });
});
