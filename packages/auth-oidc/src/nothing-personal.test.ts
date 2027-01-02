import { describe, expect, it } from 'vitest';
import { saysNothingPersonal } from './nothing-personal.js';

/** All data is synthetic. */
const ID = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
const NOW = 1_798_800_000;
/** What Authentik puts into it when "Include claims in id_token" is off (docs/research/sign-in-services.md). */
const BARE = {
  iss: 'https://auth.example.org/application/o/unlisted/',
  sub: ID,
  aud: 'unlisted-client',
  exp: NOW + 300,
  iat: NOW,
  auth_time: NOW - 20,
  acr: 'goauthentik.io/providers/oauth2/default',
  amr: ['pwd', 'mfa'],
  nonce: 'Xy_-7',
  at_hash: 'LDktKdoQak3Pk0cnXxCltA',
  sid: ID,
  jti: 'pVjbXUybQ2mYx0aT4cLk9sWd3nE7rHf5GzKu1oPi',
};
const HEADER = { alg: 'RS256', kid: 'key-1', typ: 'JWT' };

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenOf = (claims: unknown, header: unknown = HEADER): string =>
  `${part(header)}.${part(claims)}.signature`;
const says = (more: Readonly<Record<string, unknown>>): boolean =>
  saysNothingPersonal(tokenOf({ ...BARE, ...more }));

describe('[oidc-sign-out] whether an ID token may stand in an address', () => {
  it('may when it has only what is there for the sign-in itself', () => {
    expect(says({})).toBe(true);
    expect(saysNothingPersonal(tokenOf({ sub: ID }))).toBe(true);
    expect(says({ aud: ['unlisted-client', 'other'], azp: 'unlisted-client', nbf: NOW })).toBe(
      true,
    );
    expect(says({ c_hash: 'aZ', s_hash: 'aZ' })).toBe(true);
    const header = { ...HEADER, x5t: 'aZ', 'x5t#S256': 'aZ' };
    expect(saysNothingPersonal(tokenOf(BARE, header))).toBe(true);
  });

  it.each([
    ...['name', 'email', 'email_verified', 'preferred_username', 'nickname', 'given_name'],
    ...['groups', 'roles', 'picture', 'phone_number', 'address', 'locale', 'zoneinfo', 'upn'],
    // Of other services, of no standard, and what nobody has thought of.
    ...['act', 'cnf', 'realm_access', 'ak_proxy', 'x', '', 'SUB', 'sub ', '__proto__', 'toString'],
  ])('may not with the field %o, whatever is in it', (field) => {
    for (const value of ['Ada', '', true, null, [], ID, NOW]) {
      const claims = `${JSON.stringify(BARE).slice(0, -1)},${JSON.stringify(field)}:${JSON.stringify(value)}}`;
      const token = `${part(HEADER)}.${Buffer.from(claims).toString('base64url')}.signature`;
      expect(saysNothingPersonal(token)).toBe(false);
    }
  });

  it.each([
    ['an address', 'ada@example.org'],
    ['a name', 'ada'],
    ['a long name', 'adalovelaceofthewholehouseholdno7'],
    ['a name in the form of an id', 'adaadaad-aada-adaa-adaa-adaadaada'],
    // It can be the number of an employee or a phone.
    ['a number', '4915112345678'],
    ['no text', 7],
    ['nothing', ''],
    ['an id with more', `${ID} Ada`],
    ['an id in the second line', `Ada\n${ID}`],
  ])('may not when the id of the account is %s', (_what, sub) => {
    expect(says({ sub })).toBe(false);
  });

  it.each([ID, ID.toUpperCase(), ID.slice(0, 32), '0b0e7f3a-6a51-4c8e-9d52-1f0c9d1b2a3e'])(
    'may when it is one that nobody chose: %s',
    (sub) => {
      expect(says({ sub })).toBe(true);
    },
  );

  it.each([
    ['sid', 'ada@example.org'],
    ['sid', 'ada'],
    ['jti', 'session of Ada Example'],
    ['acr', 'ada@example.org'],
    ['acr', { name: 'Ada' }],
    ['amr', 'Ada Example'],
    ['amr', ['pwd', 'ada@example.org']],
    ['amr', [['pwd']]],
    ['aud', ['unlisted-client', 'Ada Example']],
    ['azp', 'Ada Example'],
    ['azp', 'ada%40example.org'],
    ['iss', 'https://ada@auth.example.org/'],
    ['auth_time', 'yesterday'],
    ['exp', null],
    ['nonce', { ada: 1 }],
  ])('may not when %s is %j', (field, value) => {
    expect(says({ [field]: value })).toBe(false);
  });

  it('may not without an id, or when there is something unknown at the front', () => {
    expect(saysNothingPersonal(tokenOf({ iss: BARE.iss }))).toBe(false);
    for (const header of [{ ...HEADER, email: 'x' }, { ...HEADER, kid: 'ada@example.org' }, []]) {
      expect(saysNothingPersonal(tokenOf(BARE, header))).toBe(false);
    }
  });

  it('may not when it cannot be read', () => {
    const good = tokenOf(BARE);
    for (const token of ['', 'a', 'a.b.c', `${good}.more`, good.replace(/\.signature$/, '')]) {
      expect(saysNothingPersonal(token)).toBe(false);
    }
    for (const claims of [null, [], 'Ada', 7, [BARE]]) {
      expect(saysNothingPersonal(tokenOf(claims))).toBe(false);
    }
  });

  it('may not when a field is there twice, because only the last one is looked at', () => {
    const twice = `{"sub":"ada@example.org",${JSON.stringify(BARE).slice(1)}`;
    const token = `${part(HEADER)}.${Buffer.from(twice).toString('base64url')}.signature`;
    expect(saysNothingPersonal(token)).toBe(false);
  });
});
