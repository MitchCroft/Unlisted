import { ROUTES, Secret, type AccountsAnswer } from '@unlisted/core';
import { SERVICE } from '@unlisted/testing';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { serviceWorld } from './service-world.test-helper.js';
import { FakeBrowser, fakeApp, origin } from '../test-support.js';

/** All data is synthetic. */
const ACCOUNTS = ROUTES.accounts.url;
const LOOK = ROUTES.lookAtLink.url;
const USE = '/api/links/password';
const PASSWORD = 'marker correct horse battery';
const DAY = 86_400_000;
const NO_ACCOUNT = 'ffffffff-0000-4000-8000-000000000001';

const reasonOf = (answer: LightMyRequestResponse): unknown => [
  answer.statusCode,
  answer.json<{ reason?: string }>().reason,
];
const tokenIn = (link: string): string => link.split('#')[1] ?? '';

/** Ann and Cas are admins, Ben is none. Ann and Ben are signed in. Somebody else has an empty browser. */
async function world() {
  const { app, setup } = fakeApp();
  onTestFinished(() => app.close());
  const ids = {
    ann: await setup.addAccount('ann@example.org', 'admin'),
    ben: await setup.addAccount('ben@example.org'),
    cas: await setup.addAccount('cas@example.org', 'admin'),
  };
  const signIn = async (email: string, password = setup.password): Promise<FakeBrowser> => {
    const browser = new FakeBrowser(app, origin);
    await browser.signIn(email, password);
    return browser;
  };
  const [ann, ben] = [await signIn('ann@example.org'), await signIn('ben@example.org')];
  const stranger = new FakeBrowser(app, origin, '192.0.2.7');
  const ask = (account: string, browser = ann) =>
    browser.ask('POST', `${ACCOUNTS}/${account}/password-link`);
  const make = async (account: string = ids.ben) => {
    const made = await ask(account);
    expect(made.statusCode).toBe(200);
    return made.json<{ id: string; link: string; endsAt: string }>();
  };
  const withdraw = (id: string, browser = ann) =>
    browser.ask('POST', `/api/admin/password-links/${id}/withdraw`);
  const choose = (token: string, more: object = {}, browser = stranger) =>
    browser.ask('POST', USE, { token, password: PASSWORD, ...more });
  const look = (token: string, browser = stranger) => browser.ask('POST', LOOK, { token });
  const listed = async (id: string = ids.ben) =>
    (await ann.ask('GET', ACCOUNTS)).json<AccountsAnswer>().accounts.find((each) => each.id === id);
  /** All that is stored but the links. */
  const accounts = () =>
    JSON.stringify([
      ...[[...setup.data.accounts.values()], [...setup.data.logins]],
      [...setup.data.sessions.keys()],
    ]);
  return {
    ...{ app, setup, ids, ann, ben, stranger, signIn },
    ...{ ask, make, withdraw, choose, look, listed, accounts },
  };
}

describe('[reset-link] a link for a new password', () => {
  it('sets it once, ends every session and the old password, and signs nobody in', async () => {
    const { setup, ids, ben, stranger, signIn, make, look, choose, listed, accounts } =
      await world();
    const { id, link, endsAt } = await make();
    expect(link).toMatch(/^http:\/\/localhost:3000\/link#/);
    expect(endsAt).toBe(new Date(setup.clock.now().getTime() + DAY).toISOString());
    const before = await listed();
    expect(before).toMatchObject({ passwordLink: { id, endsAt } });
    // Until it is used, nothing is different for Ben.
    expect(await ben.status()).toBe(200);

    expect((await look(tokenIn(link))).json()).toEqual({
      ...{ purpose: 'new-password', displayName: 'Ann Example', email: 'ben@example.org' },
    });
    const account = setup.data.accounts.get(ids.ben);
    const chosen = await choose(tokenIn(link));
    expect([chosen.statusCode, chosen.body]).toEqual([204, '']);
    expect(chosen.headers['set-cookie']).toBeUndefined();
    expect(await stranger.status()).toBe(401);
    expect(await ben.status()).toBe(401);
    expect(setup.data.accounts.get(ids.ben)).toEqual(account);
    expect(await listed()).toEqual({ ...before, passwordLink: undefined });

    expect(await (await signIn('ben@example.org')).status()).toBe(401);
    expect(await (await signIn('ben@example.org', PASSWORD)).status()).toBe(200);
    const after = accounts();
    expect(reasonOf(await choose(tokenIn(link)))).toEqual([409, 'link-over']);
    expect(accounts()).toBe(after);
  });

  it('is in the audit trail with who made it, and the owner reads that too', async () => {
    const { setup, ids, signIn, make, choose } = await world();
    setup.data.entries.length = 0;
    const { id, link } = await make();
    await choose(tokenIn(link));
    const details = { link: id, account: ids.ben, purpose: 'new-password' };
    expect(
      setup.data.entries.map(({ accountId, action, details }) => ({ accountId, action, details })),
    ).toEqual([
      ...[{ accountId: ids.ann, action: 'link-made-for-account' }].map((each) => ({
        ...each,
        details: { ...details, how: 'by-hand' },
      })),
      // Nobody knows who had it.
      { accountId: undefined, action: 'link-used', details },
    ]);
    expect(JSON.stringify(setup.data.entries)).not.toContain('example.org');
    await signIn('ben@example.org', PASSWORD);
  });

  it('can be for another admin, who keeps the right', async () => {
    const { setup, ids, signIn, make, choose } = await world();
    const { link } = await make(ids.cas);
    expect((await choose(tokenIn(link))).statusCode).toBe(204);
    expect(setup.data.accounts.get(ids.cas)).toMatchObject({ role: 'admin', status: 'active' });
    const cas = await signIn('cas@example.org', PASSWORD);
    expect((await cas.ask('GET', ACCOUNTS)).statusCode).toBe(200);
  });

  it('is for no account but its own, and takes nothing that nobody was asked for', async () => {
    const { ids, make, choose, accounts } = await world();
    const { link } = await make();
    const before = accounts();
    for (const more of [{ account: ids.cas }, { email: 'cas@example.org' }, { role: 'admin' }]) {
      expect((await choose(tokenIn(link), more)).statusCode).toBe(400);
    }
    expect(accounts()).toBe(before);
  });

  it('says what is wrong with the password, keeps the link, and shows what was typed to nobody', async () => {
    const { make, choose, accounts } = await world();
    const { link } = await make();
    const before = accounts();
    const answer = await choose(tokenIn(link), { password: 'marker' });
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toMatchObject({ problems: [{ field: 'password' }] });
    expect(answer.body).not.toContain('marker');
    expect(accounts()).toBe(before);
    expect((await choose(tokenIn(link))).statusCode).toBe(204);
  });

  it('is made for nobody who is switched off, not there, or the one who asks', async () => {
    const { ann, setup, ids, ask } = await world();
    await ann.ask('POST', `${ACCOUNTS}/${ids.ben}/disable`);
    expect(reasonOf(await ask(ids.ben))).toEqual([409, 'account-not-active']);
    // The own one needs the old password, so that an open browser is not enough.
    expect(reasonOf(await ask(ids.ann))).toEqual([409, 'own-account']);
    const asked = vi.spyOn(setup.linkRepository, 'add');
    for (const id of ['x', '%00', 'a'.repeat(99)]) {
      expect((await ask(id)).statusCode).toBe(404);
    }
    expect(asked).not.toHaveBeenCalled();
    expect((await ask(NO_ACCOUNT)).statusCode).toBe(404);
    expect(setup.data.links.size).toBe(0);
  });

  it('is open until an admin withdraws it, and the admins see that', async () => {
    const { ids, make, withdraw, look, choose, listed } = await world();
    const first = await make();
    const { id, link, endsAt } = await make();
    expect((await listed())?.passwordLink).toEqual({ id, endsAt });
    expect((await listed(ids.cas))?.passwordLink).toBeUndefined();
    expect(reasonOf(await look(tokenIn(first.link)))).toEqual([409, 'link-over']);
    expect((await withdraw(first.id)).statusCode).toBe(404);
    expect((await withdraw('x')).statusCode).toBe(404);
    expect((await withdraw(id)).statusCode).toBe(204);
    expect((await listed())?.passwordLink).toBeUndefined();
    expect(reasonOf(await look(tokenIn(link)))).toEqual([409, 'link-over']);
    expect(reasonOf(await choose(tokenIn(link)))).toEqual([409, 'link-over']);
    expect((await withdraw(id)).statusCode).toBe(404);
  });

  it('is only for admins to make, to see and to withdraw, and tells nobody else who has an account', async () => {
    const { ids, ben, stranger, ask, make, withdraw, accounts } = await world();
    const { id } = await make(ids.cas);
    const before = accounts();
    for (const [browser, status] of [
      [ben, 403],
      [stranger, 401],
    ] as const) {
      const answers = [
        await ask(ids.cas, browser),
        await ask(NO_ACCOUNT, browser),
        await ask('x', browser),
        await withdraw(id, browser),
        await withdraw(NO_ACCOUNT, browser),
      ];
      expect(
        new Set(answers.map(({ statusCode, body }) => `${String(statusCode)} ${body}`)).size,
      ).toBe(1);
      expect(answers[0]?.statusCode).toBe(status);
    }
    expect(accounts()).toBe(before);
  });
});

describe('[reset-link] an account that signs in only with the service', () => {
  it('gets none, and only the admin reads why', async () => {
    const its = await serviceWorld({ OIDC_ADMIN_GROUP: 'admins' });
    onTestFinished(() => its.close());
    const { setup, app } = its;
    await setup.addAccount('ann@example.org', 'admin');
    const ann = new FakeBrowser(app);
    await ann.signIn('ann@example.org', setup.password);
    const came = await setup
      .serviceAccountsWith({ automaticAccounts: true })
      .accountFor({ ...setup.service.person, issuer: SERVICE });
    if (!came.ok) throw new Error(came.reason);
    const url = `${ACCOUNTS}/${came.accountId}/password-link`;
    expect(reasonOf(await ann.ask('POST', url))).toEqual([409, 'no-password']);
    // One that is there all the same says to a stranger only that it does not work.
    const ben = await setup.addAccount('ben@example.org');
    const made = await ann.ask('POST', `${ACCOUNTS}/${ben}/password-link`);
    const token = tokenIn(made.json<{ link: string }>().link);
    setup.data.logins.delete('ben@example.org');
    const stranger = new FakeBrowser(app, origin, '192.0.2.7');
    const never = await stranger.ask('POST', LOOK, { token: 'never-there' });
    expect(reasonOf(never)).toEqual([409, 'link-over']);
    for (const answer of [
      await stranger.ask('POST', LOOK, { token }),
      await stranger.ask('POST', USE, { token, password: PASSWORD }),
      await stranger.ask('POST', USE, { token, password: 'x' }),
    ]) {
      expect(answer.body).toBe(never.body);
    }
  });
});

describe('[reset-link] while nobody signs in with a password', () => {
  it('is none, and an open one is refused too', async () => {
    const first = await world();
    const { link } = await first.make();
    const { setup, ids } = first;
    const its = await serviceWorld(
      { PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' },
      { setup },
    );
    onTestFinished(() => its.close());
    const stranger = new FakeBrowser(its.app);
    const before = first.accounts();
    for (const token of [tokenIn(link), 'never-there']) {
      const used = await stranger.ask('POST', USE, { token, password: PASSWORD });
      expect(reasonOf(used)).toEqual([403, 'passwords-off']);
    }
    const admin = { accountId: ids.ann, role: 'admin' } as const;
    expect(await its.container.passwordLinks.make(admin, ids.ben)).toEqual({
      ...{ ok: false, reason: 'passwords-off' },
    });
    expect(first.accounts()).toBe(before);
  });
});

describe('[links] what somebody gets who opens a link for a new password', () => {
  it('is the same for one that was used, ran out, was withdrawn, never was there or is for something else', async () => {
    const { ann, setup, ids, make, withdraw, look, choose } = await world();
    const used = tokenIn((await make()).link);
    await choose(used);
    const withdrawn = await make();
    await withdraw(withdrawn.id);
    const switchedOff = tokenIn((await make(ids.cas)).link);
    await ann.ask('POST', `${ACCOUNTS}/${ids.cas}/disable`);
    const ranOut = tokenIn((await make()).link);
    setup.clock.advanceMs(DAY);
    const answers = new Set<string>();
    for (const token of [
      used,
      tokenIn(withdrawn.link),
      switchedOff,
      ranOut,
      'never-there',
      '\u0000',
    ]) {
      for (const answer of [
        await look(token),
        await choose(token),
        await choose(token, { password: 'x' }),
      ]) {
        answers.add(`${String(answer.statusCode)} ${answer.body}`);
        await setup.timers.advance(60_000);
      }
    }
    expect([...answers]).toEqual([expect.stringContaining('"problemCode":"SIGNIN-18"')]);
  });

  it('changes nothing when it is only opened, and the two kinds of link do not stand in for each other', async () => {
    const { ann, make, look, choose, stranger, accounts } = await world();
    const { link } = await make();
    const invited = await ann.ask('POST', ROUTES.invite.url, { email: 'new@example.org' });
    const invitation = tokenIn(invited.json<{ link: string }>().link);
    const before = accounts();
    for (let count = 0; count < 30; count += 1) {
      expect((await look(tokenIn(link))).statusCode).toBe(200);
    }
    expect((await stranger.ask('GET', USE)).statusCode).toBe(404);
    expect(reasonOf(await choose(invitation))).toEqual([409, 'link-over']);
    const accept = { token: tokenIn(link), displayName: 'Nele', password: PASSWORD };
    expect(reasonOf(await stranger.ask('POST', ROUTES.acceptInvitation.url, accept))).toEqual([
      ...[409, 'link-over'],
    ]);
    expect(accounts()).toBe(before);
    expect((await choose(tokenIn(link))).statusCode).toBe(204);
  });

  it('has nothing in it about whoever made the link', async () => {
    const { ids, make, look } = await world();
    const { id, link } = await make();
    const { body, headers } = await look(tokenIn(link));
    for (const secret of [
      id,
      ids.ann,
      ids.ben,
      'ann@example.org',
      'user',
      tokenIn(link),
      'endsAt',
    ]) {
      expect(body + JSON.stringify(headers)).not.toContain(secret);
    }
  });

  it('is a wait after too many that do not work, and nothing from a page of somebody else', async () => {
    const { make, look, choose, stranger, accounts } = await world();
    const token = tokenIn((await make()).link);
    const before = accounts();
    const from = { origin: 'https://other.example' };
    const body = { token, password: PASSWORD };
    expect((await stranger.ask('POST', USE, body, from)).statusCode).toBe(403);
    for (let count = 0; count < 5; count += 1) {
      await look(`wrong-${String(count)}`);
      await choose(`wrong-${String(count)}`);
    }
    for (const answer of [await look(token), await choose(token)]) {
      expect(reasonOf(answer)).toEqual([429, 'wait']);
      expect(answer.headers['retry-after']).toBe('60');
    }
    expect(accounts()).toBe(before);
  });
});

describe('[links] the token of a link for a new password', () => {
  it('is only in the answer to whoever made it, and in no log, entry, error or other answer', async () => {
    const { ann, setup, make, look, choose, withdraw } = await world();
    const marker = 'marker-token-of-a-link';
    vi.spyOn(setup.tokens, 'newToken').mockReturnValueOnce(new Secret(marker));
    const { id, link } = await make();
    expect(tokenIn(link)).toBe(marker);
    const answers = [
      await ann.ask('GET', ACCOUNTS),
      await look(marker),
      await choose(marker, { password: 'short' }),
      await choose(marker, { more: marker }),
    ];
    const works = setup.linkRepository.use.bind(setup.linkRepository);
    setup.linkRepository.use = () => Promise.reject(new Error('The database is away'));
    answers.push(await choose(marker));
    setup.linkRepository.use = works;
    answers.push(await choose(marker), await choose(marker), await withdraw(id));
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      ...[200, 200, 400, 400, 500, 204, 409, 404],
    ]);
    expect(setup.logger.entries).not.toEqual([]);
    for (const text of [
      ...answers.map(({ body, headers }) => body + JSON.stringify(headers)),
      JSON.stringify(setup.logger.entries),
      JSON.stringify([setup.data.entries, setup.audit.written]),
      JSON.stringify([...setup.data.accounts.values()]),
    ]) {
      expect(text).not.toContain(marker);
      expect(text).not.toContain(PASSWORD);
    }
  });
});
