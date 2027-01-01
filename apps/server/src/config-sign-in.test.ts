import { inspect } from 'node:util';
import { ProblemError } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { loadConfig, type AppConfig, type Environment, type FileReader } from './config.js';

/** All data is synthetic. */
const ISSUER = 'https://id.example.org/application/o/unlisted/';
const SECRET = 'marker-client-secret';
const base = {
  BASE_URL: 'https://unlisted.example.org',
  DATA_ROOT: '/data',
  SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
};
const connected = {
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: 'unlisted-client',
  OIDC_CLIENT_SECRET: SECRET,
};
const serviceOnly = { ...connected, PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' };

const load = (settings: Environment = {}, readFile?: FileReader): AppConfig =>
  loadConfig({ ...base, ...settings }, readFile);
function refusal(settings: Environment, readFile?: FileReader): ProblemError {
  try {
    load(settings, readFile);
  } catch (error) {
    if (error instanceof ProblemError) return error;
    throw error;
  }
  throw new Error('The start was not refused');
}

describe('[auth-config] the settings of the sign-in service', () => {
  it('are all off unless they are set, and people sign in with a password', () => {
    const { service, waysToSignIn } = load();
    expect(service).toBeUndefined();
    expect(waysToSignIn).toEqual({ password: true, service: undefined });
  });

  it('need the address, the client id and the secret, and nothing else', () => {
    const { service, waysToSignIn } = load(connected);
    expect(service).toEqual({
      name: undefined,
      connection: {
        issuer: ISSUER,
        clientId: 'unlisted-client',
        clientSecret: expect.anything() as unknown,
        redirectUri: 'https://unlisted.example.org/api/oidc/callback',
        signedOutUri: 'https://unlisted.example.org/signed-out',
        allowHttp: false,
        claims: {},
      },
      allowsPrivateAddress: false,
      rules: { automaticAccounts: false },
      askAgainAfterMs: 15 * 60_000,
    });
    expect(service?.connection.clientSecret.reveal()).toBe(SECRET);
    // Letter by letter, because it is stored with each person.
    expect(waysToSignIn).toEqual({ password: true, service: ISSUER });
  });

  it('can say everything else as well', () => {
    const { service } = load({
      ...connected,
      OIDC_NAME: 'Our home',
      OIDC_SCOPES: ' openid  email groups',
      OIDC_EMAIL_CLAIM: 'mail',
      OIDC_EMAIL_VERIFIED_CLAIM: 'mail_checked',
      OIDC_NAME_CLAIM: 'nickname',
      OIDC_GROUPS_CLAIM: 'roles',
      OIDC_SECRET_IN: 'form',
      OIDC_ALLOW_PRIVATE_ADDRESS: 'true',
      OIDC_ADMIN_GROUP: 'unlisted admins',
      OIDC_USER_GROUP: 'unlisted-users',
      OIDC_AUTO_ACCOUNTS: 'true',
      OIDC_ALLOWED_DOMAINS: 'example.org, Club.example',
    });
    expect(service).toMatchObject({
      name: 'Our home',
      connection: {
        scopes: ['openid', 'email', 'groups'],
        claims: {
          email: 'mail',
          emailVerified: 'mail_checked',
          name: 'nickname',
          groups: 'roles',
        },
        secretIn: 'form',
      },
      allowsPrivateAddress: true,
      rules: {
        adminGroup: 'unlisted admins',
        userGroup: 'unlisted-users',
        automaticAccounts: true,
        allowedDomains: ['example.org', 'club.example'],
      },
    });
  });

  it.each(['OIDC_ADMIN_GROUP', 'OIDC_USER_GROUP'])(
    'look for groups only when %s is set, in the usual field',
    (name) => {
      expect(load(connected).service?.connection.claims).not.toHaveProperty('groups');
      expect(load({ ...connected, [name]: 'a' }).service?.connection.claims).toEqual({
        groups: 'groups',
      });
    },
  );

  it.each(['1', '5', '30'])('say when the service is asked again: %s minutes', (minutes) => {
    const { service } = load({ ...connected, OIDC_ASK_AGAIN_MINUTES: minutes });
    expect(service?.askAgainAfterMs).toBe(Number(minutes) * 60_000);
  });

  it.each(['0', '31', '60', '-5', '1.5', '1e1', '0x5', 'marker', '"15"', '٣'])(
    'need a number of minutes that keeps the limits: %s',
    (minutes) => {
      const { problemCode, message } = refusal({ ...connected, OIDC_ASK_AGAIN_MINUTES: minutes });
      expect(problemCode).toBe('START-33');
      expect(message).toMatch(/^OIDC_ASK_AGAIN_MINUTES .* from 1 to 30/);
      expect(message).not.toContain('marker');
    },
  );

  it('take the secret from a file too, without the line break at the end', () => {
    const { OIDC_CLIENT_SECRET: _, ...rest } = connected;
    const settings = { ...rest, OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc' };
    const { service } = load(settings, () => `${SECRET}\n`);
    expect(service?.connection.clientSecret.reveal()).toBe(SECRET);
    // A job could read the file.
    const weaker = refusal({ ...settings, JOB_ISOLATION: 'weaker' }, () => SECRET);
    expect(weaker.problemCode).toBe('START-23');
    expect(weaker.message).toContain('OIDC_CLIENT_SECRET');
  });

  it('show the secret nowhere when they are printed', () => {
    const config = load(connected);
    for (const shown of [JSON.stringify(config), inspect(config, { depth: 9, showHidden: true })]) {
      expect(shown).not.toContain('marker');
    }
  });
});

describe('[auth-config] a fault in the settings of the service stops the start', () => {
  it.each([
    ['OIDC_ISSUER', 'marker'],
    ['OIDC_ISSUER', '"https://id.example.org/"'],
    ['OIDC_ISSUER', 'ftp://marker.example.org'],
    ['OIDC_ISSUER', 'https://marker:marker@id.example.org/'],
    ['OIDC_ISSUER', 'https://id.example.org/?marker=1'],
    ['OIDC_ISSUER', 'https://id.example.org/marker/.well-known/openid-configuration'],
    ['OIDC_NAME', 'm'.repeat(61)],
    ['OIDC_NAME', 'marker\u202e'],
    ['OIDC_SCOPES', 'openid "marker"'],
    ['OIDC_SECRET_IN', 'marker'],
    ['OIDC_ALLOW_HTTP', 'marker'],
    ['OIDC_ALLOW_HTTP', 'True'],
    ['OIDC_ALLOW_PRIVATE_ADDRESS', 'yes marker'],
    ['OIDC_AUTO_ACCOUNTS', '1'],
    ['OIDC_ALLOWED_DOMAINS', 'example.org, *.marker.example'],
    ['OIDC_ALLOWED_DOMAINS', 'example.org,,marker.example'],
    ['OIDC_ALLOWED_DOMAINS', ','],
    ['OIDC_ALLOWED_DOMAINS', 'marker@example.org'],
    ['OIDC_GROUPS_CLAIM', 'marker'],
  ])('with its name, and without the value: %s %j', (name, value) => {
    const { problemCode, message } = refusal({ ...connected, [name]: value });
    expect(problemCode).toBe('START-33');
    expect(message).toMatch(new RegExp(`\\b${name}\\b`));
    expect(message).not.toMatch(/marker|mmm/);
  });

  it('takes http only with its own setting', () => {
    const plain = { ...connected, OIDC_ISSUER: 'http://id.home.example/' };
    const { problemCode, message } = refusal(plain);
    expect(problemCode).toBe('START-33');
    expect(message).toMatch(/OIDC_ISSUER.*OIDC_ALLOW_HTTP/);
    expect(load({ ...plain, OIDC_ALLOW_HTTP: 'true' }).service?.connection.allowHttp).toBe(true);
    // The setting for the pages of the app says nothing about the service.
    expect(refusal({ ...plain, ALLOW_HTTP_SIGN_IN: 'true' }).problemCode).toBe('START-33');
  });

  it.each(Object.keys(connected))('names %s when only that one is missing', (name) => {
    const { problemCode, message } = refusal({ ...connected, [name]: undefined });
    expect(problemCode).toBe('START-33');
    expect(message).toMatch(new RegExp(`\\b${name}\\b`));
    expect(message).not.toContain('marker');
  });

  it.each([
    { OIDC_ADMIN_GROUP: 'admins' },
    { OIDC_NAME: 'Our home' },
    { OIDC_ALLOW_HTTP: 'false' },
  ])('does not take %j without a service', (settings) => {
    const { problemCode, message } = refusal(settings);
    expect(problemCode).toBe('START-33');
    expect(message).toContain(Object.keys(settings)[0]);
    expect(message).toContain('OIDC_ISSUER');
  });

  it('names one that the app does not have, because it could be one that keeps people out', () => {
    const { problemCode, message } = refusal({ ...connected, OIDC_USERS_GROUP: 'marker' });
    expect(problemCode).toBe('START-33');
    expect(message).toContain('OIDC_USERS_GROUP');
    expect(message).not.toContain('marker');
    for (const name of ['OIDC_USERS_GROUP', 'oidc_user_group']) {
      expect(refusal({ ...connected, [name]: '' }).message).toContain(`${name} is no setting`);
    }
  });

  const EVERY_NAME = [
    'OIDC_ISSUER',
    'OIDC_CLIENT_ID',
    'OIDC_CLIENT_SECRET',
    'OIDC_CLIENT_SECRET_FILE',
    'OIDC_NAME',
    'OIDC_SCOPES',
    'OIDC_EMAIL_CLAIM',
    'OIDC_EMAIL_VERIFIED_CLAIM',
    'OIDC_NAME_CLAIM',
    'OIDC_GROUPS_CLAIM',
    'OIDC_SECRET_IN',
    'OIDC_ALLOW_HTTP',
    'OIDC_ALLOW_PRIVATE_ADDRESS',
    'OIDC_ADMIN_GROUP',
    'OIDC_USER_GROUP',
    'OIDC_AUTO_ACCOUNTS',
    'OIDC_ALLOWED_DOMAINS',
    'PASSWORD_SIGN_IN',
  ];
  // A compose file passes a variable on that has no value, and a group that is lost so lets everybody in.
  it.each(EVERY_NAME)('does not take %s without a value for one that is not there', (name) => {
    for (const settings of [{}, connected, serviceOnly]) {
      for (const empty of ['', ' ', '\n\t ']) {
        const { problemCode, message } = refusal({ ...settings, [name]: empty });
        expect(problemCode).toBe('START-33');
        expect(message).toMatch(new RegExp(`^${name} .*no value.*take .* out`));
      }
      // As in a test or a program that starts this one. No environment of the system has that.
      expect(() => load({ ...settings, OIDC_NAME: undefined })).not.toThrow();
    }
  });

  it.each([
    'OIDC_CLIENT_ID',
    'OIDC_CLIENT_SECRET',
    'OIDC_ADMIN_GROUP',
    'OIDC_USER_GROUP',
    'OIDC_EMAIL_CLAIM',
    'OIDC_EMAIL_VERIFIED_CLAIM',
    'OIDC_NAME_CLAIM',
    'OIDC_GROUPS_CLAIM',
  ])('notices quotes around %s, and does not repeat what is in them', (name) => {
    const settings = { ...connected, OIDC_USER_GROUP: 'users' };
    for (const value of ['"marker"', "'marker'", ' "marker" ']) {
      const { problemCode, message } = refusal({ ...settings, [name]: value });
      expect(problemCode).toBe('START-33');
      expect(message).toMatch(new RegExp(`\\b${name}\\b.*quotes`));
      expect(message).not.toContain('marker');
    }
    // One alone, or some inside, can belong to the value.
    for (const value of ['"marker', 'mar"ker', '"', 'the "marker" one']) {
      expect(() => load({ ...settings, [name]: value })).not.toThrow();
    }
  });

  it('notices quotes around the secret in a file too', () => {
    const { OIDC_CLIENT_SECRET: _, ...rest } = connected;
    const settings = { ...rest, OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc' };
    const { problemCode, message } = refusal(settings, () => `"${SECRET}"\n`);
    expect(problemCode).toBe('START-33');
    expect(message).toMatch(/OIDC_CLIENT_SECRET_FILE.*quotes/);
    expect(message).not.toContain('marker');
  });
});

describe('[auth-config] switching passwords off', () => {
  it('works with a service and a group for admins, and accounts are made by themselves', () => {
    const { service, waysToSignIn } = load(serviceOnly);
    expect(waysToSignIn).toEqual({ password: false, service: ISSUER });
    expect(service?.rules).toEqual({ adminGroup: 'admins', automaticAccounts: true });
    const explicit = load({ ...serviceOnly, OIDC_AUTO_ACCOUNTS: 'true' });
    expect(explicit.service?.rules.automaticAccounts).toBe(true);
  });

  it.each([
    [{ PASSWORD_SIGN_IN: 'false' }, ['OIDC_ISSUER', 'OIDC_ADMIN_GROUP']],
    [{ ...serviceOnly, OIDC_ADMIN_GROUP: undefined }, ['OIDC_ADMIN_GROUP']],
    [{ ...serviceOnly, OIDC_ADMIN_GROUP: undefined, OIDC_USER_GROUP: 'a' }, ['OIDC_ADMIN_GROUP']],
    [{ ...serviceOnly, OIDC_AUTO_ACCOUNTS: 'false' }, ['OIDC_AUTO_ACCOUNTS']],
  ] as const)('is refused when nobody could get in or be an admin (%#)', (settings, names) => {
    const { problemCode, message } = refusal(settings);
    expect(problemCode).toBe('START-34');
    for (const name of ['PASSWORD_SIGN_IN', ...names]) expect(message).toContain(name);
    expect(message).not.toContain('marker');
  });

  it.each(['no', 'False', '0', 'marker'])('takes only true and false, not %j', (value) => {
    const { problemCode, message } = refusal({ ...serviceOnly, PASSWORD_SIGN_IN: value });
    expect(problemCode).toBe('START-34');
    expect(message).toContain('PASSWORD_SIGN_IN');
    expect(message).not.toContain('marker');
  });

  it.each([
    'PASSWORD_SIGNIN',
    'PASSWORDS_SIGN_IN',
    'PASSWORD_SIGN_ON',
    'PASWORD_SIGN_IN',
    'PASSWORD-SIGN-IN',
    'password_sign_in',
  ])('does not pass over %s, with which they would stay on', (name) => {
    for (const settings of [{}, serviceOnly]) {
      const { problemCode, message } = refusal({ ...settings, [name]: 'marker' });
      expect(problemCode).toBe('START-33');
      expect(message).toMatch(/PASSWORD_SIGN_IN/);
      expect(message).not.toContain('marker');
    }
    expect(refusal({ PASSWORD_SIGNIN: '' }).message).toContain('PASSWORD_SIGNIN is no setting');
  });

  it('takes no other setting for a misspelled one', () => {
    for (const name of ['ALLOW_HTTP_SIGN_IN', 'PASSWORD', 'POSTGRES_PASSWORD', 'SIGN_IN', 'PWD']) {
      expect(load({ [name]: 'true' }).waysToSignIn.password).toBe(true);
    }
  });

  it('does not switch them off when it says true', () => {
    expect(load({ PASSWORD_SIGN_IN: 'true' }).waysToSignIn.password).toBe(true);
  });
});
