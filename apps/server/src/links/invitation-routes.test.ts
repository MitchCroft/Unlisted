import {
  ROUTES,
  Secret,
  type InvitationAnswer,
  type InvitationsAnswer,
  type LinkLookedAt,
} from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { serviceWorld } from '../auth/service-world.test-helper.js';
import { FakeBrowser, fakeApp, origin } from '../test-support.js';

/** All data is synthetic. */
const LIST = ROUTES.invitations.url;
const LOOK = ROUTES.lookAtLink.url;
const ACCEPT = ROUTES.acceptInvitation.url;
const NEW = 'New@Example.org';
const PASSWORD = 'marker correct horse battery';
const DAY = 86_400_000;

const reasonOf = (answer: LightMyRequestResponse): unknown => [
  answer.statusCode,
  answer.json<{ reason?: string }>().reason,
];
const tokenIn = (link: string): string => link.split('#')[1] ?? '';

/** Ann is the only admin, and signed in. So is Ben, who is none. Somebody else has an empty browser. */
async function world(settings: Record<string, string> = {}) {
  const { app, setup } = fakeApp(settings);
  onTestFinished(() => app.close());
  const ids = {
    ann: await setup.addAccount('ann@example.org', 'admin'),
    ben: await setup.addAccount('ben@example.org'),
  };
  const signIn = async (email: string, from?: string): Promise<FakeBrowser> => {
    const browser = new FakeBrowser(app, origin, from);
    await browser.signIn(email, setup.password);
    return browser;
  };
  const [ann, ben] = [await signIn('ann@example.org'), await signIn('ben@example.org')];
  const stranger = new FakeBrowser(app, origin, '192.0.2.7');
  const invite = async (email = NEW): Promise<InvitationAnswer> => {
    const made = await ann.ask('POST', LIST, { email });
    expect(made.statusCode).toBe(200);
    return made.json();
  };
  const accept = (token: string, more: object = {}, browser = stranger) =>
    browser.ask('POST', ACCEPT, {
      ...{ token, displayName: 'Nele Example', password: PASSWORD },
      ...more,
    });
  const look = (token: string, browser = stranger) => browser.ask('POST', LOOK, { token });
  const listed = async (): Promise<InvitationsAnswer> => (await ann.ask('GET', LIST)).json();
  /** All that could have changed. */
  const everything = () =>
    JSON.stringify([
      [...setup.data.accounts.values()],
      [...setup.data.logins],
      [...setup.data.links],
      setup.data.entries,
    ]);
  return { app, setup, ids, ann, ben, stranger, invite, accept, look, listed, everything };
}

describe('[invitation] from an admin to an account', () => {
  it('goes with a link that works once, and adds somebody who sees no person and is no admin', async () => {
    const { setup, stranger, invite, look, accept, listed } = await world();
    const { id, link, endsAt } = await invite();
    expect(link).toMatch(/^http:\/\/localhost:3000\/link#/);
    expect(endsAt).toBe(new Date(setup.clock.now().getTime() + 7 * DAY).toISOString());
    expect(await listed()).toEqual({
      invitations: [{ id, email: NEW, endsAt, isOpen: true }],
      damaged: [],
      takesPasswords: true,
    });

    const looked = await look(tokenIn(link));
    expect(looked.json<LinkLookedAt>()).toEqual({ purpose: 'invitation', email: NEW });
    const accepted = await accept(tokenIn(link));
    expect([accepted.statusCode, accepted.body]).toEqual([204, '']);
    // They sign in like everybody.
    expect(accepted.headers['set-cookie']).toBeUndefined();
    expect(await stranger.status()).toBe(401);
    const who = await stranger.signIn(NEW, PASSWORD);
    expect(who.json()).toMatchObject({ displayName: 'Nele Example', email: NEW, role: 'user' });
    expect((await stranger.ask('GET', '/api/people')).json()).toEqual({
      ...{ people: [], unreadable: [] },
    });
    for (const url of [LIST, ROUTES.accounts.url]) {
      expect((await stranger.ask('GET', url)).statusCode).toBe(403);
    }
    expect((await listed()).invitations).toEqual([]);
    expect(reasonOf(await accept(tokenIn(link)))).toEqual([409, 'link-over']);
  });

  it('takes no role, and nothing else that nobody was asked for', async () => {
    const { ann, invite, accept, everything } = await world();
    const { link } = await invite();
    const before = everything();
    for (const more of [{ role: 'admin' }, { email: 'other@example.org' }]) {
      expect((await accept(tokenIn(link), more)).statusCode).toBe(400);
    }
    const more = { email: 'other@example.org', role: 'admin' };
    expect((await ann.ask('POST', LIST, more)).statusCode).toBe(400);
    expect(everything()).toBe(before);
  });

  it('says what is wrong with the name and the password, by the names of the fields', async () => {
    const { invite, accept, everything } = await world();
    const { link } = await invite();
    const before = everything();
    const answer = await accept(tokenIn(link), { displayName: ' ', password: 'marker' });
    expect(answer.statusCode).toBe(400);
    expect(
      answer.json<{ problems: { field: string }[] }>().problems.map(({ field }) => field),
    ).toEqual(['displayName', 'password']);
    expect(answer.body).not.toContain('marker');
    expect(everything()).toBe(before);
    expect((await accept(tokenIn(link))).statusCode).toBe(204);
  });

  it('is refused for an address that has an account, before and after the link is made', async () => {
    const { ann, setup, invite, accept, everything } = await world();
    expect(reasonOf(await ann.ask('POST', LIST, { email: 'BEN@example.org' }))).toEqual([
      ...[409, 'address-has-account'],
    ]);
    const typo = await ann.ask('POST', LIST, { email: 'ben' });
    expect(typo.statusCode).toBe(400);
    expect(typo.json()).toMatchObject({ problems: [{ field: 'email' }] });
    const { link } = await invite();
    await setup.addAccount('new@example.org');
    const before = everything();
    expect(reasonOf(await accept(tokenIn(link)))).toEqual([409, 'address-has-account']);
    expect(everything()).toBe(before);
  });

  it('ends when an admin withdraws it, and is off the list', async () => {
    const { ann, invite, look, accept, listed } = await world();
    const { id, link } = await invite();
    const withdraw = (which: string) => ann.ask('POST', `${LIST}/${which}/withdraw`);
    expect((await withdraw(id)).statusCode).toBe(204);
    expect((await listed()).invitations).toEqual([]);
    expect(reasonOf(await look(tokenIn(link)))).toEqual([409, 'link-over']);
    expect(reasonOf(await accept(tokenIn(link)))).toEqual([409, 'link-over']);
    expect((await withdraw(id)).statusCode).toBe(404);
  });

  it('is not looked up by an id that is none', async () => {
    const { ann, setup } = await world();
    const asked = vi.spyOn(setup.linkRepository, 'withdraw');
    for (const id of ['x', '%00', 'a'.repeat(99)]) {
      expect((await ann.ask('POST', `${LIST}/${id}/withdraw`)).statusCode).toBe(404);
    }
    expect(asked).not.toHaveBeenCalled();
  });

  it('is only for admins to make, to see and to withdraw', async () => {
    const { ben, stranger, invite, everything } = await world();
    const { id } = await invite();
    const before = everything();
    for (const [browser, status] of [
      [ben, 403],
      [stranger, 401],
    ] as const) {
      for (const answer of [
        await browser.ask('GET', LIST),
        await browser.ask('POST', LIST, { email: 'other@example.org' }),
        await browser.ask('POST', `${LIST}/${id}/withdraw`),
      ]) {
        expect(answer.statusCode).toBe(status);
        expect(answer.body).not.toContain('example.org');
      }
    }
    expect(everything()).toBe(before);
  });
});

describe('[invitation] while nobody signs in with a password', () => {
  it('is none, and an open one is refused too', async () => {
    const { link, setup } = await (async () => {
      const first = await world();
      return { link: (await first.invite()).link, setup: first.setup };
    })();
    const its = await serviceWorld(
      { PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' },
      { setup },
    );
    onTestFinished(() => its.close());
    const stranger = new FakeBrowser(its.app);
    const before = JSON.stringify([...setup.data.accounts.values()]);
    for (const token of [tokenIn(link), 'never-there']) {
      expect(reasonOf(await stranger.ask('POST', LOOK, { token }))).toEqual([403, 'passwords-off']);
      const body = { token, displayName: 'Nele Example', password: PASSWORD };
      expect(reasonOf(await stranger.ask('POST', ACCEPT, body))).toEqual([403, 'passwords-off']);
    }
    expect(JSON.stringify([...setup.data.accounts.values()])).toBe(before);
  });
});

describe('[links] what somebody gets who opens a link', () => {
  it('is the same for a link that was used, ran out, was withdrawn or never was there', async () => {
    const { ann, setup, invite, look, accept } = await world();
    const used = tokenIn((await invite('used@example.org')).link);
    await accept(used);
    const withdrawn = await invite('withdrawn@example.org');
    await ann.ask('POST', `${LIST}/${withdrawn.id}/withdraw`);
    const ranOut = tokenIn((await invite()).link);
    setup.clock.advanceMs(7 * DAY);
    const answers = new Set<string>();
    for (const token of [used, tokenIn(withdrawn.link), ranOut, 'never-there', 'x', '%00\u0000']) {
      for (const answer of [await look(token), await accept(token)]) {
        answers.add(`${String(answer.statusCode)} ${answer.body}`);
        await setup.timers.advance(60_000);
      }
    }
    expect([...answers]).toEqual([expect.stringContaining('"reason":"link-over"')]);
    expect([...answers][0]).toContain('"problemCode":"SIGNIN-18"');
  });

  it('changes nothing when it is only opened, however often', async () => {
    const { setup, stranger, invite, look, everything } = await world();
    const { link } = await invite();
    const before = everything();
    for (const path of [link, `${origin}/link`]) {
      for (const method of ['GET', 'HEAD'] as const) {
        await stranger.ask(method, new URL(path).pathname);
      }
    }
    for (let count = 0; count < 30; count += 1) {
      expect((await look(tokenIn(link))).statusCode).toBe(200);
    }
    // And nobody can use it with a request that a mail program sends by itself.
    expect((await stranger.ask('GET', LOOK)).statusCode).toBe(404);
    expect((await stranger.ask('GET', ACCEPT)).statusCode).toBe(404);
    expect(everything()).toBe(before);
    expect(setup.data.sessions.size).toBe(2);
  });

  it('has nothing in it about whoever made the link', async () => {
    const { ids, invite, look } = await world();
    const { id, link } = await invite();
    const { body, headers } = await look(tokenIn(link));
    for (const text of [body, JSON.stringify(headers)]) {
      for (const secret of [id, ids.ann, 'ann@example.org', 'Ann', tokenIn(link), 'endsAt']) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it('is a wait after too many that do not work, also for one that does', async () => {
    const { invite, look, accept, stranger, ann } = await world();
    for (let count = 0; count < 10; count += 1) await look(`wrong-${String(count)}`);
    const token = tokenIn((await invite()).link);
    for (const answer of [await look('wrong'), await look(token), await accept(token)]) {
      expect(reasonOf(answer)).toEqual([429, 'wait']);
      expect(answer.headers['retry-after']).toBe('60');
    }
    // Only for whoever tried them.
    expect((await look(token, ann)).statusCode).toBe(200);
    expect(await stranger.status()).toBe(401);
  });

  it('takes nothing from a page of somebody else', async () => {
    const { stranger, invite, everything } = await world();
    const token = tokenIn((await invite()).link);
    const before = everything();
    const body = { token, displayName: 'Nele Example', password: PASSWORD };
    const answer = await stranger.ask('POST', ACCEPT, body, { origin: 'https://other.example' });
    expect(answer.statusCode).toBe(403);
    expect(everything()).toBe(before);
  });
});

describe('[links] the token of a link', () => {
  it('is only in the answer to whoever made it, and in no log, entry, error or other answer', async () => {
    const { ann, setup, invite, listed, accept, look } = await world();
    const marker = 'marker-token-of-a-link';
    vi.spyOn(setup.tokens, 'newToken').mockReturnValueOnce(new Secret(marker));
    const { id, link } = await invite();
    expect(tokenIn(link)).toBe(marker);
    const answers = [
      await look(marker),
      await accept(marker, { password: 'short' }),
      await accept(marker, { more: marker }),
      await look(marker.repeat(20)),
    ];
    // Something fails while it is used.
    const works = setup.linkRepository.use.bind(setup.linkRepository);
    setup.linkRepository.use = () => Promise.reject(new Error('The database is away'));
    answers.push(await accept(marker));
    expect(answers.at(-1)?.statusCode).toBe(500);
    setup.linkRepository.use = works;
    answers.push(await accept(marker), await accept(marker), await look(marker));
    answers.push(await ann.ask('POST', `${LIST}/${id}/withdraw`));
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([
      ...[200, 400, 400, 400, 500, 204, 409, 409, 404],
    ]);
    expect(setup.logger.entries).not.toEqual([]);
    for (const text of [
      ...answers.map(({ body, headers }) => body + JSON.stringify(headers)),
      JSON.stringify(await listed()),
      JSON.stringify(setup.logger.entries),
      JSON.stringify([setup.data.entries, setup.audit.written]),
      JSON.stringify([...setup.data.accounts.values()]),
    ]) {
      expect(text).not.toContain(marker);
      expect(text).not.toContain(PASSWORD);
    }
  });
});
