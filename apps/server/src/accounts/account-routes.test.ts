import { ROUTES, type AccountId, type AccountsAnswer } from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { serviceWorld, signInAtService } from '../auth/service-world.test-helper.js';
import { FakeBrowser, as, fakeApp, signedInByHeader } from '../test-support.js';

/** All data is synthetic. */
const LIST = ROUTES.accounts.url;
type Change = 'disable' | 'enable' | 'role';
const change = (
  browser: FakeBrowser,
  account: AccountId | string,
  what: Change,
  role?: 'admin' | 'user',
): Promise<LightMyRequestResponse> =>
  browser.ask('POST', `${LIST}/${account}/${what}`, role === undefined ? undefined : { role });
const listFor = async (browser: FakeBrowser): Promise<AccountsAnswer> =>
  (await browser.ask('GET', LIST)).json();
const refusalOf = (answer: LightMyRequestResponse): unknown => [
  answer.statusCode,
  answer.json<{ reason?: string }>().reason,
];

/** Ann is the only admin, and signed in. So is Ben, who is none. */
async function world() {
  const { app, setup } = fakeApp();
  onTestFinished(() => app.close());
  const ids = {
    ann: await setup.addAccount('ann@example.org', 'admin'),
    ben: await setup.addAccount('ben@example.org'),
  };
  const signIn = async (email: string): Promise<FakeBrowser> => {
    const browser = new FakeBrowser(app);
    await browser.signIn(email, setup.password);
    return browser;
  };
  const [ann, ben] = [await signIn('ann@example.org'), await signIn('ben@example.org')];
  /** What was written down since the accounts were added. */
  const changes = () =>
    setup.data.entries
      .filter(({ action }) => /^(admin-right|account-(dis|en)abled)/.test(action))
      .map(({ accountId, action, details }) => [accountId, action, details]);
  return { app, setup, ids, ann, ben, changes, signIn };
}

describe('[admin-role] the routes of the accounts', () => {
  it('let an admin make somebody an admin, who then is one in the open session', async () => {
    const { ann, ben, ids } = await world();
    expect((await ben.ask('GET', LIST)).statusCode).toBe(403);
    expect((await change(ann, ids.ben, 'role', 'admin')).statusCode).toBe(204);
    expect((await listFor(ben)).accounts.map(({ role }) => role)).toEqual(['admin', 'admin']);
    // Also from somebody else who is one, and from oneself.
    expect((await change(ben, ids.ann, 'role', 'user')).statusCode).toBe(204);
    expect((await ann.ask('GET', LIST)).statusCode).toBe(403);
    expect((await change(ben, ids.ann, 'role', 'admin')).statusCode).toBe(204);
    expect((await change(ben, ids.ben, 'role', 'user')).statusCode).toBe(204);
    expect((await ben.ask('GET', LIST)).statusCode).toBe(403);
  });

  it('let nobody else do anything, also not for themselves', async () => {
    const { app, ben, ids, changes } = await world();
    for (const [browser, status] of [
      [ben, 403],
      [new FakeBrowser(app), 401],
    ] as const) {
      const answers = [
        await browser.ask('GET', LIST),
        await change(browser, ids.ben, 'role', 'admin'),
        await change(browser, ids.ann, 'role', 'user'),
        await change(browser, ids.ann, 'disable'),
        await change(browser, ids.ben, 'enable'),
        await change(browser, 'ffffffff-0000-4000-8000-000000000001', 'disable'),
      ];
      expect(answers.map(({ statusCode }) => statusCode)).toEqual(answers.map(() => status));
      for (const { body } of answers) expect(body).not.toContain('example.org');
    }
    expect(changes()).toEqual([]);
  });

  it('refuse whoever lost the right while the request was on its way', async () => {
    const { setup } = fakeApp();
    const ids = [
      await setup.addAccount('ann@example.org', 'admin'),
      await setup.addAccount('ben@example.org', 'admin'),
    ] as const;
    const [ann, ben] = ids.map((accountId) => ({ accountId, role: 'admin' as const }));
    if (ann === undefined || ben === undefined) throw new Error('Expected two');
    // Whom a request comes from was looked up before, and says "admin" for both.
    const { app } = fakeApp({}, { setup, adapters: { actorSource: signedInByHeader([ann, ben]) } });
    onTestFinished(() => app.close());
    const disable = (who: typeof ann, whom: typeof ann) =>
      app.inject({
        ...{ method: 'POST', url: `${LIST}/${whom.accountId}/disable`, headers: as(who) },
      });
    const both = await Promise.all([disable(ann, ben), disable(ben, ann)]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([204, 403]);
    expect((await disable(ben, ann)).statusCode).toBe(403);
    expect([...setup.data.accounts.values()].filter((its) => its.status === 'active')).toHaveLength(
      1,
    );
  });

  it('sign somebody out at once whose account is disabled, and let them in again after', async () => {
    const { ann, ben, ids, setup, signIn } = await world();
    const elsewhere = await signIn('ben@example.org');
    expect((await change(ann, ids.ben, 'disable')).statusCode).toBe(204);
    expect([await ben.status(), await elsewhere.status()]).toEqual([401, 401]);
    expect((await ben.signIn('ben@example.org', setup.password)).statusCode).toBe(401);
    expect(await ann.status()).toBe(200);
    expect((await change(ann, ids.ben, 'enable')).statusCode).toBe(204);
    // The old sessions are gone for good.
    expect(await elsewhere.status()).toBe(401);
    expect((await ben.signIn('ben@example.org', setup.password)).statusCode).toBe(200);
  });

  it('keep the last admin who can sign in, and say so in the list before', async () => {
    const { ann, ids, changes } = await world();
    const last = async () =>
      (await listFor(ann)).accounts.filter((its) => its.isLastAdmin).map(({ id }) => id);
    expect(await last()).toEqual([ids.ann]);
    expect(refusalOf(await change(ann, ids.ann, 'disable'))).toEqual([409, 'last-admin']);
    expect(refusalOf(await change(ann, ids.ann, 'role', 'user'))).toEqual([409, 'last-admin']);
    expect(changes()).toEqual([]);
    expect(await ann.status()).toBe(200);
    await change(ann, ids.ben, 'role', 'admin');
    expect(await last()).toEqual([]);
    expect((await change(ann, ids.ann, 'disable')).statusCode).toBe(204);
    expect(await ann.status()).toBe(401);
  });

  it('know no account with another id, whatever it looks like', async () => {
    const { ann, ids, changes, setup } = await world();
    const asked = (['disable', 'enable', 'setRole'] as const).map((what) =>
      vi.spyOn(setup.accountRepository, what),
    );
    for (const id of [
      ...['ffffffff-0000-4000-8000-000000000001', 'x', '%00', `${ids.ben}%00`],
      ...[ids.ben.replaceAll('-', ''), `${ids.ben}%0A`, 'a'.repeat(99)],
    ]) {
      for (const what of ['disable', 'enable', 'role'] as const) {
        const answer = await change(ann, id, what, what === 'role' ? 'admin' : undefined);
        expect(answer.statusCode, id).toBe(404);
      }
    }
    // Postgres fails on some texts, so it is asked only about the one that looks like an id.
    expect(asked.map(({ mock }) => mock.calls.length)).toEqual([1, 1, 1]);
    expect(changes()).toEqual([]);
  });

  it('take no other role, and nothing beside it', async () => {
    const { ann, ids, changes } = await world();
    for (const body of [{}, { role: 'owner' }, { role: 'admin', status: 'active' }, undefined]) {
      const answer = await ann.ask('POST', `${LIST}/${ids.ben}/role`, body);
      expect(answer.statusCode).toBe(400);
    }
    expect(changes()).toEqual([]);
  });
});

const GROUPS = { OIDC_ADMIN_GROUP: 'admins', OIDC_USER_GROUP: 'users' };

describe('[admin-role] the accounts beside a sign-in service', () => {
  const withService = async (settings: Record<string, string>) => {
    const its = await serviceWorld(settings);
    onTestFinished(() => its.close());
    const { app, service, setup } = its;
    await setup.addAccount('ann@example.org', 'admin');
    const [ann, ada] = [new FakeBrowser(app), new FakeBrowser(app)];
    await ann.signIn('ann@example.org', setup.password);
    service.person = { ...service.person, groups: ['users'] };
    await signInAtService(service, ada);
    const of = async (email: string) => {
      const found = (await listFor(ann)).accounts.find((each) => each.email === email);
      if (found === undefined) throw new Error('This one is not in the list');
      return found;
    };
    return { ...its, ann, ada, of };
  };

  it('are only shown where its group decides who is an admin', async () => {
    const { ann, ada, of } = await withService(GROUPS);
    const list = await listFor(ann);
    expect(list).toMatchObject({
      takesPasswords: true,
      service: { name: 'Our home', adminGroup: 'admins' },
    });
    const its = await of('ada@example.org');
    expect(its).toMatchObject({
      ...{ role: 'user', canSignIn: true, serviceDecides: true },
      signsInWith: ['service'],
    });
    expect(await of('ann@example.org')).toMatchObject({ serviceDecides: false, isLastAdmin: true });
    for (const role of ['admin', 'user'] as const) {
      expect(refusalOf(await change(ann, its.id, 'role', role))).toEqual([409, 'service-decides']);
    }
    // Keeping somebody out is for the admin all the same, and the service does not bring them back.
    expect((await change(ann, its.id, 'disable')).statusCode).toBe(204);
    expect(await ada.status()).toBe(401);
  });

  it('are changed here where no group does', async () => {
    const { ann, of } = await withService({});
    expect((await listFor(ann)).service).toEqual({ name: 'Our home' });
    const its = await of('ada@example.org');
    expect(its.serviceDecides).toBe(false);
    expect((await change(ann, its.id, 'role', 'admin')).statusCode).toBe(204);
    expect(await of('ada@example.org')).toMatchObject({ role: 'admin' });
  });

  it('do not come back through the service once they are disabled', async () => {
    const { ann, app, service, of } = await withService(GROUPS);
    await change(ann, (await of('ada@example.org')).id, 'disable');
    const next = new FakeBrowser(app);
    await signInAtService(service, next);
    expect(await next.status()).toBe(401);
    expect((await listFor(ann)).accounts).toHaveLength(2);
    expect(await of('ada@example.org')).toMatchObject({ status: 'disabled' });
  });
});

describe('[isolation-rule-2] the list of accounts', () => {
  // The setup of the tests gives everybody the same name.
  it('has these things about each, and no others', async () => {
    const { ann, ids, app } = await world();
    expect(await listFor(ann)).toEqual({
      takesPasswords: true,
      accounts: [
        {
          ...{ id: ids.ann, displayName: 'Ann Example', email: 'ann@example.org', role: 'admin' },
          ...{ status: 'active', canSignIn: true, isLastAdmin: true, serviceDecides: false },
          signsInWith: ['password'],
        },
        {
          ...{ id: ids.ben, displayName: 'Ann Example', email: 'ben@example.org', role: 'user' },
          ...{ status: 'active', canSignIn: true, isLastAdmin: false, serviceDecides: false },
          signsInWith: ['password'],
        },
      ],
    });
    const answer = await ann.ask('GET', LIST);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(app.hasRoute({ method: 'GET', url: `${LIST}/:account` })).toBe(false);
  });
});

describe('[audit-trail] the changes of accounts', () => {
  it('are written down once each, with who did it, and never with a name or an address', async () => {
    const { ann, ids, changes, setup } = await world();
    for (const [what, role] of [
      ['role', 'admin'],
      ['role', 'admin'],
      ['role', 'user'],
      ['disable', undefined],
      ['disable', undefined],
      ['enable', undefined],
      ['enable', undefined],
    ] as const) {
      expect((await change(ann, ids.ben, what, role)).statusCode).toBe(204);
    }
    await change(ann, ids.ann, 'disable');
    const details = { account: ids.ben };
    expect(changes()).toEqual([
      [ids.ann, 'admin-right-given', details],
      [ids.ann, 'admin-right-taken', details],
      [ids.ann, 'account-disabled', details],
      [ids.ann, 'account-enabled', details],
    ]);
    const kept = JSON.stringify([setup.data.entries, setup.logger.entries]);
    for (const word of ['example.org', 'Ben', 'Ann']) expect(kept).not.toContain(word);
  });
});
