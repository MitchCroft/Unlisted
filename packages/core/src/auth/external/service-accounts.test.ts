import { inspect } from 'node:util';
import { FakeServiceAuthProvider, SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { Account, WaysToSignIn } from '../../ports/account-repository.js';
import type { ExternalIdentity } from '../../ports/auth-provider.js';
import type { FirstAdmin } from '../first-admin.js';
import type { ServiceAccounts } from './service-accounts.js';
import { ServiceRulesError, type ServiceRules } from './service-rules.js';

const HOUR = 60 * 60_000;
const { person: ada } = new FakeServiceAuthProvider();
const person = (more: Partial<ExternalIdentity> = {}): ExternalIdentity => ({ ...ada, ...more });
const refused = (reason: string): object => ({ ok: false, reason });

const GROUPS = { adminGroup: 'unlisted-admins', userGroup: 'unlisted-users' } as const;
const ADMINS = ['unlisted-admins'];
const USERS = ['staff', 'unlisted-users'];
const SERVICE_ONLY = { password: false, service: SERVICE } as const;

describe('accounts for people from the sign-in service', () => {
  let app: SignInSetup;
  let accounts: ServiceAccounts;
  beforeEach(() => {
    app = new SignInSetup();
    accounts = app.serviceAccountsWith();
  });

  /** The account that somebody gets. */
  const enter = async (
    who: ExternalIdentity = ada,
    from: ServiceAccounts = accounts,
  ): Promise<AccountId> => {
    const result = await from.accountFor(who);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    return result.accountId;
  };
  const stored = (): readonly Account[] => [...app.data.accounts.values()];
  const all = (): string => inspect(app.data, { depth: Infinity });
  const withRules = (rules: Partial<ServiceRules>, ways?: WaysToSignIn): ServiceAccounts =>
    app.serviceAccountsWith(rules, ways);
  const entries = (): readonly object[] =>
    app.data.entries.map(({ accountId, action, details }) => ({ accountId, action, details }));
  const isSignedIn = async (token: Secret | undefined): Promise<boolean> =>
    token !== undefined && (await app.sessions.find(token)) !== undefined;

  describe('[oidc-matching] somebody who comes for the first time', () => {
    it('gets an account of their own, and the same one the next time', async () => {
      const first = await enter();
      expect(stored()).toEqual([
        {
          id: first,
          displayName: 'Ada Example',
          email: 'ada@example.org',
          role: 'user',
          status: 'active',
          addressKnownBy: 'service',
        },
      ]);
      expect(await enter()).toBe(first);
      expect(await enter(person({ displayName: 'Somebody Else' }))).toBe(first);
      expect(stored()).toMatchObject([{ displayName: 'Ada Example' }]);
      const other = await enter(person({ subject: 'Person-7', email: 'bea@example.org' }));
      expect(other).not.toBe(first);
      expect(stored()).toHaveLength(2);
      expect(await app.sessions.start(first, 'service')).toBeDefined();
    });

    it('gets one account when they come twice at the same moment', async () => {
      const ids = await Promise.all([enter(), enter(), enter()]);
      expect(new Set(ids).size).toBe(1);
      expect(stored()).toHaveLength(1);
      expect(app.data.identities).toHaveLength(1);
    });

    it('gets none unless accounts are made automatically, or nobody has a password', async () => {
      const invitedOnly = withRules({ automaticAccounts: false });
      expect(await invitedOnly.accountFor(ada)).toEqual(refused('no-account'));
      expect(stored()).toEqual([]);
      await enter(ada, withRules({ automaticAccounts: false }, SERVICE_ONLY));
      // Who has an account gets in, whatever is set for new ones.
      expect((await invitedOnly.accountFor(ada)).ok).toBe(true);
    });

    it.each([
      [true, {}],
      [false, {}],
      [true, { automaticAccounts: false }],
      [true, { allowedDomains: ['example.net'] }],
    ] as const)(
      'gets none when an account has their address, and is not connected to it (%#)',
      async (emailVerified, rules) => {
        await app.addAccount('Ada@Example.org');
        const before = all();
        for (const ways of [undefined, SERVICE_ONLY]) {
          const answer = await withRules(rules, ways).accountFor(
            person({ email: 'ADA@example.org', emailVerified }),
          );
          expect(answer).toEqual(refused('address-has-account'));
        }
        expect(all()).toBe(before);
      },
    );

    it('gets none either when the account with their address came from the service', async () => {
      await enter(person({ emailVerified: false }));
      const before = all();
      for (const emailVerified of [true, false]) {
        const other = person({ subject: 'person-8', emailVerified });
        expect(await accounts.accountFor(other)).toEqual(refused('address-has-account'));
      }
      expect(all()).toBe(before);
    });
  });

  describe('[oidc-matching] a list of allowed domains', () => {
    const allowed = { allowedDomains: ['Example.org', 'club.example', 'münchen.example'] };

    it.each(['ada@example.org', 'Ada@EXAMPLE.ORG', 'ada@München.example'])(
      'lets %s have an account',
      async (email) => {
        expect((await withRules(allowed).accountFor(person({ email }))).ok).toBe(true);
      },
    );

    it.each([
      'ada@myclub.example',
      'ada@club.example.net',
      'ada@mail.club.example',
      'ada@clu.example',
      // With a Cyrillic letter.
      'ada@\u0441lub.example',
      'club.example@example.net',
      'ada@munchen.example',
      'ada@example.com',
    ])('refuses %s, whose domain only looks similar', async (email) => {
      const answer = await withRules(allowed).accountFor(person({ email }));
      expect(answer).toEqual(refused('domain-not-allowed'));
      expect(stored()).toEqual([]);
    });

    it('never lets an address pass that the service does not vouch for', async () => {
      const answer = await withRules(allowed).accountFor(person({ emailVerified: false }));
      expect(answer).toEqual(refused('address-not-confirmed'));
      expect(stored()).toEqual([]);
    });

    it('counts only for new accounts', async () => {
      const id = await enter(person({ email: 'ada@example.net' }));
      const again = person({ email: 'ada@example.net', emailVerified: false });
      expect(await enter(again, withRules(allowed))).toBe(id);
    });
  });

  describe('[oidc-matching] the groups', () => {
    it.each([
      [GROUPS, ADMINS, 'admin'],
      [GROUPS, USERS, 'user'],
      [GROUPS, [...USERS, ...ADMINS], 'admin'],
      [{ adminGroup: 'unlisted-admins' }, ADMINS, 'admin'],
      [{ adminGroup: 'unlisted-admins' }, [], 'user'],
      [{ userGroup: 'unlisted-users' }, [...USERS, 'admin', 'unlisted-admins'], 'user'],
      [{}, ['admin', 'unlisted-admins'], 'user'],
      [{}, undefined, 'user'],
    ])('decide who may come in, and as what (%#)', async (rules, groups, role) => {
      accounts = withRules(rules);
      const id = await enter(person({ groups }));
      expect(stored()).toMatchObject([{ id, role }]);
      // The same again changes nothing.
      const before = all();
      await enter(person({ groups }));
      expect(all()).toBe(before);
    });

    it.each([[[]], [['staff']], [['Unlisted-Users']], [[' unlisted-users']], [['']]])(
      'refuse somebody who is in neither of the two: %j',
      async (groups) => {
        expect(await withRules(GROUPS).accountFor(person({ groups }))).toEqual(
          refused('no-access'),
        );
        expect(stored()).toEqual([]);
      },
    );

    it('end all sessions of somebody who is in neither any more, and leave the rest', async () => {
      accounts = withRules(GROUPS);
      const id = await enter(person({ groups: USERS }));
      const other = await enter(person({ subject: 'b', email: 'b@example.org', groups: USERS }));
      const tokens = await Promise.all([id, id].map((each) => app.sessions.start(each, 'service')));
      const others = await app.sessions.start(other, 'service');
      const before = stored();
      expect(await accounts.accountFor(person({ groups: ['staff'] }))).toEqual(
        refused('no-access'),
      );
      expect(await Promise.all(tokens.map(isSignedIn))).toEqual([false, false]);
      expect(await isSignedIn(others)).toBe(true);
      expect(stored()).toEqual(before);
      expect(await enter(person({ groups: USERS }))).toBe(id);
    });

    it.each([{ adminGroup: 'unlisted-admins' }, { userGroup: 'unlisted-users' }, GROUPS])(
      'say nothing when the answer does not name them, so nobody loses anything by it (%#)',
      async (rules) => {
        accounts = withRules(rules);
        const silent = person({ groups: undefined });
        expect(await accounts.accountFor(silent)).toEqual(refused('groups-missing'));
        expect(stored()).toEqual([]);
        const id = await enter(person({ groups: [...ADMINS, ...USERS] }));
        await enter(
          person({ subject: 'b', email: 'b@example.org', groups: [...ADMINS, ...USERS] }),
        );
        const token = await app.sessions.start(id, 'service');
        const before = all();
        expect(await accounts.accountFor({ ...silent, email: 'new@example.org' })).toEqual(
          refused('groups-missing'),
        );
        expect(all()).toBe(before);
        expect(await isSignedIn(token)).toBe(true);
      },
    );
  });

  describe('[oidc-matching] the right of an admin', () => {
    const boss = person({ subject: 'boss', email: 'boss@example.org', groups: ADMINS });

    it('comes and goes with the group, and counts at once in open sessions', async () => {
      accounts = withRules(GROUPS);
      await enter(boss);
      const id = await enter(person({ groups: USERS }));
      const token = await app.sessions.start(id, 'service');
      if (token === undefined) throw new Error('not signed in');
      for (const [groups, role] of [
        [ADMINS, 'admin'],
        [USERS, 'user'],
      ] as const) {
        expect(await enter(person({ groups }))).toBe(id);
        expect(await app.sessions.find(token)).toMatchObject({ accountId: id, role });
      }
    });

    it('goes together with the sessions when somebody is in neither group any more', async () => {
      accounts = withRules(GROUPS);
      await enter(boss);
      const id = await enter(person({ groups: ADMINS }));
      const token = await app.sessions.start(id, 'service');
      expect(await accounts.accountFor(person({ groups: [] }))).toEqual(refused('no-access'));
      expect(app.data.accounts.get(id)).toMatchObject({ role: 'user', status: 'active' });
      expect(await isSignedIn(token)).toBe(false);
    });

    it.each([{}, { userGroup: 'unlisted-users' }])(
      'is not touched by the service without a group for admins (%#)',
      async (rules) => {
        accounts = withRules(rules);
        const id = await enter(person({ groups: [...ADMINS, ...USERS] }));
        expect(app.data.accounts.get(id)).toMatchObject({ role: 'user' });
        await app.accounts.setRole(app.admin, id, 'admin');
        await app.addAccount('root@example.org', 'admin');
        await enter(person({ groups: USERS }));
        expect(app.data.accounts.get(id)).toMatchObject({ role: 'admin' });
        if (rules.userGroup === undefined) return;
        expect(await accounts.accountFor(person({ groups: [] }))).toEqual(refused('no-access'));
        expect(app.data.accounts.get(id)).toMatchObject({ role: 'admin' });
      },
    );

    it('stays with the last admin who can sign in, and the log says so', async () => {
      accounts = withRules(GROUPS);
      const id = await enter(person({ groups: ADMINS }));
      // An admin who cannot sign in is no help.
      const gone = await enter(boss);
      await app.accounts.disable(app.admin, gone);
      const token = await app.sessions.start(id, 'service');
      const before = app.data.entries.length;

      expect(await enter(person({ groups: USERS }))).toBe(id);
      expect(app.data.accounts.get(id)).toMatchObject({ role: 'admin' });
      expect(await isSignedIn(token)).toBe(true);
      expect(app.logger.entries).toMatchObject([
        { level: 'warn', fields: { problemCode: 'SIGNIN-04' } },
      ]);

      // Access is another matter: the group decides about that alone.
      expect(await accounts.accountFor(person({ groups: [] }))).toEqual(refused('no-access'));
      expect(app.data.accounts.get(id)).toMatchObject({ role: 'admin' });
      expect(await isSignedIn(token)).toBe(false);
      expect(app.data.entries).toHaveLength(before);

      await enter(person({ subject: 'c', email: 'c@example.org', groups: ADMINS }));
      await enter(person({ groups: USERS }));
      expect(app.data.accounts.get(id)).toMatchObject({ role: 'user' });
    });

    it('goes when only an admin with a password is left, unless nobody can use one', async () => {
      const root = await app.addAccount('root@example.org', 'admin');
      for (const [ways, role] of [
        [SERVICE_ONLY, 'admin'],
        [undefined, 'user'],
      ] as const) {
        accounts = withRules(GROUPS, ways);
        const id = await enter(person({ groups: ADMINS }));
        await enter(person({ groups: USERS }));
        expect(app.data.accounts.get(id)).toMatchObject({ role });
      }
      expect(app.data.accounts.get(root)).toMatchObject({ role: 'admin' });
    });
  });

  it('[oidc-matching] a disabled account stays out, whatever the groups and the address say', async () => {
    accounts = withRules(GROUPS);
    const id = await enter(person({ groups: USERS }));
    await app.accounts.disable(app.admin, id);
    const before = all();
    for (const groups of [ADMINS, USERS, [], undefined]) {
      const answer = await accounts.accountFor(person({ groups, email: 'new@example.org' }));
      expect(answer).toEqual(refused('account-not-active'));
    }
    expect(all()).toBe(before);
    expect(await app.sessions.start(id, 'service')).toBeUndefined();
  });

  describe('[oidc-matching] an address that has changed at the service', () => {
    const emailOf = (id: AccountId) => app.data.accounts.get(id)?.email;
    const addressOf = (id: AccountId) => {
      const { email, isVerified } = app.data.identities.find((each) => each.accountId === id) ?? {};
      return { email, isVerified };
    };

    it('comes into the account, which stays the same one', async () => {
      const id = await enter();
      expect(await enter(person({ email: 'Ada.New@example.org' }))).toBe(id);
      expect(emailOf(id)).toBe('Ada.New@example.org');
      expect(addressOf(id)).toEqual({ email: 'Ada.New@example.org', isVerified: true });
      // The old one is free, and whoever has it now is somebody else.
      expect(await enter(person({ subject: 'person-8' }))).not.toBe(id);
      // Only written in another way.
      const before = all();
      await enter(person({ email: ' ADA.new@example.org' }));
      expect(all()).toBe(before);
    });

    it.each(['bea@example.org', 'BEA@Example.org '])(
      'never becomes the address that another account has: "%s"',
      async (email) => {
        const bea = await app.addAccount('Bea@example.org');
        const id = await enter();
        const before = all();
        expect(await enter(person({ email }))).toBe(id);
        expect(all()).toBe(before);
        expect([emailOf(id), emailOf(bea)]).toEqual(['ada@example.org', 'Bea@example.org']);
        expect(app.logger.entries).toMatchObject([
          { level: 'warn', fields: { problemCode: 'SIGNIN-03' } },
        ]);
      },
    );

    it('does not replace the old one until the service vouches for it', async () => {
      const id = await enter();
      const before = all();
      const unconfirmed = person({ email: 'new@example.org', emailVerified: false });
      expect(await enter(unconfirmed)).toBe(id);
      expect(all()).toBe(before);
      expect(app.logger.entries).toMatchObject([
        { level: 'warn', fields: { problemCode: 'SIGNIN-05' } },
      ]);
      // The same if the service does not vouch for the old one either.
      await enter(person({ emailVerified: false }));
      await enter(unconfirmed);
      expect(addressOf(id)).toEqual({ email: 'ada@example.org', isVerified: false });
      await enter(person({ email: 'new@example.org' }));
      expect(addressOf(id)).toEqual({ email: 'new@example.org', isVerified: true });
    });

    it('leaves the one with which somebody signs in here', async () => {
      const id = await app.addAccount('ada@example.org');
      app.data.connect(id, { issuer: SERVICE, subject: 'person-7', email: 'ada@example.org' });
      await enter(person({ email: 'new@example.org' }));
      expect(emailOf(id)).toBe('ada@example.org');
      expect((await app.signIn('ada@example.org')).ok).toBe(true);
      expect(entries()).not.toContainEqual(expect.objectContaining({ action: 'address-changed' }));
    });
  });

  describe('[oidc-matching] what the service sends', () => {
    it.each([
      '',
      'ada',
      'ada@example',
      'ada@example.org\nBcc: bea@example.org',
      'ada@example.org, bea@example.org',
      'Ada Example <ada@example.org>',
      'ada\u202E@example.org',
      'ada@example.org\u200B',
      `${'a'.repeat(250)}@example.org`,
    ])('is refused if the address is none: %j', async (email) => {
      const before = all();
      expect(await accounts.accountFor(person({ email }))).toEqual(refused('address-unusable'));
      expect(all()).toBe(before);
    });

    it.each(['', 'a\u0000', 'a\u0000b', 'a\n', '\uD800', 'x'.repeat(256), 'x'.repeat(1_000_000)])(
      'is refused if nobody can store who it is (%#)',
      async (subject) => {
        expect(await accounts.accountFor(person({ subject }))).toEqual(refused('subject-unusable'));
        expect(stored()).toEqual([]);
      },
    );

    it('is stored exactly as it is where it says who it is', async () => {
      const subjects = ['x'.repeat(255), ' a', 'a ', 'A', 'a', 'é', 'e\u0301', 'auth0|7', "'; --"];
      const ids = new Set<AccountId>();
      for (const [index, subject] of subjects.entries()) {
        ids.add(await enter(person({ subject, email: `${String(index)}@example.org` })));
      }
      expect(ids.size).toBe(subjects.length);
      expect(app.data.identities.map(({ subject }) => subject)).toEqual(subjects);
    });

    it.each([
      ['  Ada\r\n\tExample  ', 'Ada Example'],
      ['Ada \u202Elpmaxe\u202C\u200B', 'Ada lpmaxe'],
      ['Ada\u0000\u0007\uD800', 'Ada'],
      ['Zoë Łukasz 李', 'Zoë Łukasz 李'],
      ['<b>Ada</b>', '<b>Ada</b>'],
      ['x'.repeat(1000), 'x'.repeat(200)],
      [`${'x'.repeat(199)}\u{1F600}`, 'x'.repeat(199)],
      [' \u200B\u3164\n', 'ada@example.org'],
      ['', 'ada@example.org'],
      ['ada@example.org\n', 'ada@example.org'],
    ])('has its name cleaned before it is stored: %j', async (displayName, name) => {
      await enter(person({ displayName }));
      expect(stored()).toMatchObject([{ displayName: name }]);
    });

    it('is a mistake of the app when it comes from another service than the one set up', async () => {
      const other = person({ issuer: SERVICE.slice(0, -1) });
      await expect(accounts.accountFor(other)).rejects.toThrow('another sign-in service');
      expect(stored()).toEqual([]);
    });
  });

  it.each([
    ['adminGroup', { adminGroup: '' }],
    ['adminGroup', { adminGroup: ' ' }],
    ['userGroup', { ...GROUPS, userGroup: '' }],
    ['allowedDomains', { allowedDomains: [] }],
    ['allowedDomains', { allowedDomains: ['example.org', ''] }],
    ['allowedDomains', { allowedDomains: ['@example.org'] }],
    ['allowedDomains', { allowedDomains: ['ada@example.org'] }],
    ['allowedDomains', { allowedDomains: ['*.example.org'] }],
    ['allowedDomains', { allowedDomains: ['localhost'] }],
  ])('[oidc-matching] a setting that cannot be meant is refused: %s (%#)', (setting, rules) => {
    const make = (): unknown => withRules(rules);
    expect(make).toThrow(ServiceRulesError);
    expect(make).toThrow(expect.objectContaining({ setting }) as Error);
    expect(make).toThrow(/^(?!.*ada@).*$/);
  });

  describe('[first-start] the first admin', () => {
    let first: FirstAdmin;
    beforeEach(() => {
      first = app.firstAdminWith({ password: true, service: SERVICE });
    });
    /** The code that a start of the app shows. */
    const shown = async (): Promise<Secret> => {
      const code = await first.open(undefined);
      if (code === undefined) throw new Error('No code was made');
      return code;
    };
    const setUp = (code: Secret, email: string) =>
      first.setUp({ ...app.typed(email), code, from: undefined });

    it('is the first person of the group for admins, and then the code does not work any more', async () => {
      accounts = withRules(GROUPS);
      const code = await shown();
      await enter(person({ subject: 'u', email: 'u@example.org', groups: USERS }));
      expect(await first.isOpen()).toBe(true);
      const id = await enter(person({ groups: ADMINS }));
      expect(app.data.accounts.get(id)).toMatchObject({ role: 'admin' });
      expect(await first.isOpen()).toBe(false);
      expect(await setUp(code, 'ben@example.org')).toEqual(refused('closed'));
      expect(stored()).toHaveLength(2);

      // After a restart it is there again, for the day on which the service does not work.
      const next = await shown();
      await enter(person({ groups: ADMINS }));
      expect(await first.isOpen()).toBe(true);
      expect((await setUp(next, 'ben@example.org')).ok).toBe(true);
    });

    it('gets an account although none are made by themselves, and after that nobody does', async () => {
      const invitedOnly = withRules({ ...GROUPS, automaticAccounts: false });
      const code = await shown();
      const user = person({ subject: 'u', email: 'u@example.org', groups: USERS });
      expect(await invitedOnly.accountFor(user)).toEqual(refused('no-account'));
      const unknown = person({ groups: undefined });
      expect(await invitedOnly.accountFor(unknown)).toEqual(refused('groups-missing'));
      const id = await enter(person({ groups: ADMINS }), invitedOnly);
      expect(app.data.accounts.get(id)).toMatchObject({ role: 'admin' });
      expect(await setUp(code, 'ben@example.org')).toEqual(refused('closed'));

      // The day after.
      const second = person({ subject: 'v', email: 'v@example.org', groups: ADMINS });
      expect(await invitedOnly.accountFor(second)).toEqual(refused('no-account'));
      expect(await invitedOnly.accountFor(user)).toEqual(refused('no-account'));
      expect(await enter(person({ groups: ADMINS }), invitedOnly)).toBe(id);
      expect(stored()).toHaveLength(1);
    });

    it('gets none in this way when there is an admin with a password', async () => {
      await app.addAccount('ben@example.org', 'admin');
      const invitedOnly = withRules({ ...GROUPS, automaticAccounts: false });
      expect(await invitedOnly.accountFor(person({ groups: ADMINS }))).toEqual(
        refused('no-account'),
      );
    });

    it('gets none past any other check', async () => {
      const first = person({ groups: ADMINS });
      const rules = { ...GROUPS, automaticAccounts: false };
      const elsewhere = withRules({ ...rules, allowedDomains: ['example.net'] });
      expect(await elsewhere.accountFor(first)).toEqual(refused('domain-not-allowed'));
      const listed = withRules({ ...rules, allowedDomains: ['example.org'] });
      expect(await listed.accountFor({ ...first, emailVerified: false })).toEqual(
        refused('address-not-confirmed'),
      );
      await app.addAccount('ada@example.org');
      expect(await listed.accountFor(first)).toEqual(refused('address-has-account'));
      expect(stored()).toHaveLength(1);
    });

    it('is nobody from the service without that group', async () => {
      accounts = withRules({ userGroup: 'unlisted-users' });
      const code = await shown();
      await enter(person({ groups: [...ADMINS, ...USERS] }));
      expect(stored()).toMatchObject([{ role: 'user' }]);
      expect((await setUp(code, 'ben@example.org')).ok).toBe(true);
    });

    it.each([0, 1])('is one of the two who come at the same moment (%#)', async (order) => {
      accounts = withRules(GROUPS);
      const code = await shown();
      const both = [
        () => accounts.accountFor(person({ groups: ADMINS })),
        () => setUp(code, 'ada@example.org'),
      ];
      const answers = await Promise.all((order === 0 ? both : both.toReversed()).map((go) => go()));
      expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
      expect(stored()).toMatchObject([{ role: 'admin', email: 'ada@example.org' }]);
    });
  });

  describe('[audit-trail] what happened', () => {
    it('is written down in the same step, by nobody in the app', async () => {
      accounts = withRules(GROUPS);
      await app.accounts.add(app.admin, app.typed('root@example.org'), 'admin');
      app.data.entries.length = 0;
      const id = await enter(person({ groups: USERS }));
      await enter(person({ groups: ADMINS }));
      await enter(person({ groups: USERS, email: 'new@example.org' }));
      const nobody = { accountId: undefined, details: { account: id } };
      expect(entries()).toEqual([
        { ...nobody, action: 'account-added', details: { account: id, role: 'user' } },
        { ...nobody, action: 'admin-right-given' },
        { ...nobody, action: 'admin-right-taken' },
        { ...nobody, action: 'address-changed' },
      ]);
      const before = structuredClone([stored(), app.data.identities]);
      vi.spyOn(app.data, 'record').mockImplementation(() => {
        throw new Error('no entry');
      });
      for (const who of [
        person({ groups: ADMINS }),
        person({ groups: USERS, email: 'other@example.org' }),
        person({ groups: USERS, subject: 'b', email: 'b@example.org' }),
      ]) {
        await expect(accounts.accountFor(who)).rejects.toThrow('no entry');
      }
      expect([stored(), app.data.identities]).toEqual(before);
    });

    it('is one entry with a count for those who were refused, and a line in the log once an hour', async () => {
      accounts = withRules({ ...GROUPS, allowedDomains: ['example.org'] });
      const marker = (more: Partial<ExternalIdentity>): ExternalIdentity =>
        person({
          subject: 'marker-subject',
          email: 'marker@example.org',
          displayName: 'Marker Name',
          groups: [...USERS, 'marker-group'],
          ...more,
        });
      const id = await enter(marker({}));
      await app.addAccount('marker-2@example.org');
      const wrong: readonly Partial<ExternalIdentity>[] = [
        { groups: undefined },
        { groups: ['marker-group'] },
        { subject: 'marker-3', groups: undefined },
        { subject: 'marker-3', groups: ['marker-group'] },
        { subject: 'marker-3', email: 'marker-2@example.org' },
        { subject: 'marker-3', email: 'marker@example.net' },
        { subject: 'marker-3', email: 'marker-3@example.org', emailVerified: false },
        { email: 'marker' },
        { subject: 'marker\u0000' },
      ];
      for (const each of [...wrong, ...wrong]) {
        expect((await accounts.accountFor(marker(each))).ok).toBe(false);
      }
      await withRules({ automaticAccounts: false }).accountFor(
        marker({ subject: 'marker-4', email: 'marker-4@example.org' }),
      );
      await app.accounts.disable(app.admin, id);
      await accounts.accountFor(marker({}));
      await app.failed.stop();

      const counted = (why: string, times: number, account?: AccountId): object => ({
        action: account === undefined ? 'login-refused' : 'login-refused-to-account',
        accountId: undefined,
        details: { why, times, minutes: 0, ...(account === undefined ? {} : { account }) },
      });
      const written = app.audit.written.map(({ action, accountId, details }) => ({
        ...{ action, accountId, details },
      }));
      expect(written).toEqual([
        counted('groups-missing', 2, id),
        counted('no-access', 2, id),
        counted('groups-missing', 2),
        counted('no-access', 2),
        counted('address-has-account', 2),
        counted('domain-not-allowed', 2),
        counted('address-not-confirmed', 2),
        counted('address-unusable', 2),
        counted('subject-unusable', 2),
        counted('no-account', 1),
        counted('account-not-active', 1, id),
      ]);

      const logged = app.logger.entries.map(({ level, fields }) => ({ level, ...fields }));
      expect(logged).toEqual(
        [
          ['SIGNIN-01', 'groups-missing'],
          ['SIGNIN-02', 'no-access'],
          ['SIGNIN-03', 'address-has-account'],
          ['SIGNIN-06', 'domain-not-allowed'],
          ['SIGNIN-06', 'address-not-confirmed'],
          ['SIGNIN-05', 'address-unusable'],
          ['SIGNIN-05', 'subject-unusable'],
          ['SIGNIN-06', 'no-account'],
        ].map(([problemCode, why]) => ({ level: 'warn', problemCode, why })),
      );
      const seen = inspect([app.logger.entries, app.audit.written, app.data.entries], {
        depth: Infinity,
      });
      expect(seen).not.toMatch(/marker/i);

      await app.timers.advance(HOUR);
      await accounts.accountFor(marker({ subject: 'marker-5', groups: [] }));
      expect(app.logger.entries).toHaveLength(logged.length + 1);
    });
  });
});
