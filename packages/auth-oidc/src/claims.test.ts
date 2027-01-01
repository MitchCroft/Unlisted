import { refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { afterEach, describe, expect, it } from 'vitest';
import type { ClaimNames } from './oidc-settings.js';
import { setUp, type Setup } from './sign-in-setup.test-helper.js';

let its: Setup;
const start = async (claims?: ClaimNames): Promise<Setup> => {
  its = await setUp(claims === undefined ? {} : { settings: { claims } });
  return its;
};
afterEach(() => its.service.stop());

const ADA = {
  sub: 'person-7',
  email: 'ada@example.org',
  email_verified: true,
  name: 'Ada Example',
};

describe('[oidc-login] the names of the fields', () => {
  it('can be others', async () => {
    const { service } = await start({
      email: 'mail',
      emailVerified: 'mail_checked',
      name: 'https://example.org/called',
      groups: 'roles',
    });
    service.person = {
      ...ADA,
      mail: 'ada@work.example.org',
      mail_checked: true,
      'https://example.org/called': 'A. Example',
      roles: ['staff'],
      groups: ['wrong ones'],
    };
    expect(await its.signIn()).toMatchObject({
      email: 'ada@work.example.org',
      emailVerified: true,
      displayName: 'A. Example',
      groups: ['staff'],
    });
  });

  it('can be one that every object in JavaScript has, which is no field of the answer', async () => {
    const { service } = await start({ groups: 'constructor', name: 'toString' });
    service.person = ADA;
    const { displayName, groups } = await its.signIn();
    expect({ displayName, groups }).toEqual({ displayName: 'ada@example.org', groups: undefined });
  });
});

describe('[oidc-login] whether the email address is verified', () => {
  it.each([false, undefined, null, 'true', 1, [true]])(
    'is no if the service says %j',
    async (said) => {
      const { service } = await start();
      service.person = { ...ADA, email_verified: said };
      expect((await its.signIn()).emailVerified).toBe(false);
    },
  );

  it('is known if the usual name of the field is set', async () => {
    const { service } = await start({ email: 'email' });
    service.person = ADA;
    expect((await its.signIn()).emailVerified).toBe(true);
  });

  it('is not known for an address from another field', async () => {
    const { service } = await start({ email: 'mail' });
    service.person = { ...ADA, mail: 'somebody-else@example.org' };
    const { email, emailVerified } = await its.signIn();
    expect({ email, emailVerified }).toEqual({
      email: 'somebody-else@example.org',
      emailVerified: false,
    });
  });

  it('is never taken from another answer than the address', async () => {
    const { service } = await start();
    service.person = { sub: 'person-7', email: 'not-hers@example.org', name: 'Ada' };
    service.userInfo = { email_verified: true };
    expect(await its.signIn()).toMatchObject({
      email: 'not-hers@example.org',
      emailVerified: false,
    });
    service.userInfo = { email: 'ada@example.org', email_verified: true };
    expect(await its.signIn()).toMatchObject({ email: 'ada@example.org', emailVerified: true });
  });
});

describe('[oidc-login] what is not in the proof', () => {
  it('is asked for, with the same person', async () => {
    const { service } = await start({ groups: 'groups' });
    service.person = { sub: 'person-7' };
    service.userInfo = { ...ADA, groups: ['staff'] };
    expect(await its.signIn()).toMatchObject({
      subject: 'person-7',
      email: 'ada@example.org',
      emailVerified: true,
      displayName: 'Ada Example',
      groups: ['staff'],
    });
  });

  it('is not asked for if nothing is missing', async () => {
    const { service } = await start({ groups: 'groups' });
    service.person = { ...ADA, groups: [] };
    service.userInfo = { groups: ['admins'] };
    expect((await its.signIn()).groups).toEqual([]);
    expect(service.asked).not.toContain('/userinfo');
  });

  it('cannot be asked for if the service has no address for that', async () => {
    const { service } = await start({ groups: 'groups' });
    service.metadata = { userinfo_endpoint: undefined };
    service.person = ADA;
    expect((await its.signIn()).groups).toBeUndefined();
  });

  it.each(['person-8', undefined, 7])('is refused if it is about %j', async (sub) => {
    const { service } = await start();
    service.person = { sub: 'person-7' };
    service.userInfo = { ...ADA, sub };
    const { problem } = await refusalOf(its.signIn());
    expect(problem).toBe(sub === 'person-8' ? 'another-person' : 'answer-unusable');
  });

  it('has to be signed by the service if it is sent as a token', async () => {
    const { service } = await start();
    service.metadata = { userinfo_signing_alg_values_supported: ['ES256'] };
    service.person = { sub: 'person-7' };
    service.userInfo = ADA;
    service.signsUserInfo = true;
    expect(await its.signIn()).toMatchObject({ email: 'ada@example.org', emailVerified: true });
    const answer = await its.begin();
    // The proof is signed with the right key, and only then the service takes another one.
    service.changesProof = (proof) => {
      service.signsWithWrongKey = true;
      return proof;
    };
    expect((await refusalOf(its.provider.completeLogin(answer))).problem).toBe('proof-not-signed');
  });

  it('is refused if the service does not want to say it', async () => {
    const { service } = await start();
    service.person = { sub: 'person-7', email: 'ada@example.org' };
    service.answersWith('/userinfo', (_request, response) => {
      response.writeHead(401, { 'www-authenticate': 'Bearer error="invalid_token"' }).end();
    });
    expect((await refusalOf(its.signIn())).problem).toBe('answer-unusable');
  });
});

describe('[oidc-login] groups', () => {
  it('that are not in the answer are not "in no group"', async () => {
    const { service } = await start({ groups: 'groups' });
    service.person = ADA;
    expect((await its.signIn()).groups).toBeUndefined();
    service.person = { ...ADA, groups: null };
    expect((await its.signIn()).groups).toBeUndefined();
    service.person = { ...ADA, groups: [] };
    expect((await its.signIn()).groups).toEqual([]);
  });

  it('that are too many for the service, so that it names a place to ask, are not in the answer', async () => {
    const { service } = await start({ groups: 'groups' });
    service.person = {
      ...ADA,
      _claim_names: { groups: 'src1' },
      _claim_sources: { src1: { endpoint: 'https://elsewhere.example.org/ada' } },
    };
    expect((await its.signIn()).groups).toBeUndefined();
  });

  it('are read at every sign-in', async () => {
    const { service } = await start({ groups: 'groups' });
    for (const groups of [['admins'], ['staff'], []]) {
      service.person = { ...ADA, groups };
      expect((await its.signIn()).groups).toEqual(groups);
    }
  });

  it('all come, however many there are', async () => {
    const { service } = await start({ groups: 'groups' });
    const groups = Array.from(
      { length: 5_000 },
      (_, at) => `a-group-with-a-long-name-${String(at)}`,
    );
    service.person = { ...ADA, groups };
    expect((await its.signIn()).groups).toEqual(groups);
  });

  it('are not cut when they are more than the app takes: nobody is signed in', async () => {
    const { service } = await start({ groups: 'groups' });
    const groups = Array.from(
      { length: 40_000 },
      (_, at) => `a-group-with-a-long-name-${String(at)}`,
    );
    service.person = { ...ADA, groups };
    expect((await refusalOf(its.signIn())).problem).toBe('answer-too-large');
  });

  // Nobody can tell whether `admins,users` is one name or two, so a text is never taken for a group.
  it.each(['admins', 'admins,users', 5, { admins: true }])(
    'that are %j and no list are not in the answer',
    async (groups) => {
      const { service } = await start({ groups: 'groups' });
      service.person = { ...ADA, groups };
      expect((await its.signIn()).groups).toBeUndefined();
    },
  );

  it.each([['admins', 5], [['admins']]].map((groups) => ({ groups })))(
    'that are a list with something else in it are refused: $groups',
    async ({ groups }) => {
      const { service } = await start({ groups: 'groups' });
      service.person = { ...ADA, groups };
      expect((await refusalOf(its.signIn())).problem).toBe('claim-unusable');
    },
  );

  it('are not looked at if no name for them is set', async () => {
    const { service } = await start();
    service.person = { ...ADA, groups: 5 };
    expect((await its.signIn()).groups).toBeUndefined();
  });
});

describe('[oidc-login] the name and the email address', () => {
  it.each([undefined, null, ''])('the address stands in for a name that is %j', async (name) => {
    const { service } = await start();
    service.person = { ...ADA, name };
    expect((await its.signIn()).displayName).toBe('ada@example.org');
  });

  it.each([undefined, null, ''])('nobody gets in with an address that is %j', async (email) => {
    const { service } = await start();
    service.person = { ...ADA, email };
    expect((await refusalOf(its.signIn())).problem).toBe('no-email');
  });

  it.each([{ email: 5 }, { email: ['ada@example.org'] }, { name: { first: 'Ada' } }, { name: 7 }])(
    'of the wrong kind are refused: %j',
    async (wrong) => {
      const { service } = await start();
      service.person = { ...ADA, ...wrong };
      expect((await refusalOf(its.signIn())).problem).toBe('claim-unusable');
    },
  );
});
