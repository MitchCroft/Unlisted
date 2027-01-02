import { SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../access/authorise.js';
import { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import type { LinkPurpose } from './link-rules.js';
import { Links } from './links.js';
import { PasswordLinks } from './password-links.js';
import { showLink } from './shown-link.js';

const DAY = 86_400_000;
const OVER = { ok: false, reason: 'link-over' };
const NO_PASSWORDS = { ok: false, reason: 'passwords-off' };
const NOT_ALLOWED = { ok: false, reason: 'not-allowed' };
const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const FROM = '192.0.2.1';
const PASSWORD = 'marker correct horse battery';

let app: SignInSetup;
let links: Links;
let passwordLinks: PasswordLinks;
let admin: Actor;
let other: Actor;
let ann: AccountId;

function appWith(ways: WaysToSignIn): { links: Links; passwordLinks: PasswordLinks } {
  const { tokens, ids, clock, timers, logger, hasher, linkRepository: repository } = app;
  const baseUrl = 'https://unlisted.example.org';
  const made = new Links({ repository, tokens, ids, clock, timers, logger, ways, baseUrl });
  return { links: made, passwordLinks: new PasswordLinks({ links: made, hasher, ways }) };
}
const tokenIn = (link: Secret) => new Secret(link.reveal().split('#')[1] ?? '');
async function make(accountId = ann, by = admin) {
  const made = await passwordLinks.make(by, accountId);
  if (!made.ok) throw new Error(`No link was made: ${made.reason}`);
  return { ...made, token: tokenIn(made.link) };
}
const choose = (token: Secret, password = PASSWORD) =>
  passwordLinks.choose({ token, from: FROM, password: new Secret(password) });
const look = (token: Secret) => showLink({ links, ways: BOTH }, { token, from: FROM });
const everything = () =>
  JSON.stringify([
    [...app.data.accounts.values()],
    [...app.data.logins],
    [...app.data.sessions.values()],
    app.data.entries,
    [...app.data.links],
  ]);

beforeEach(async () => {
  app = new SignInSetup();
  ({ links, passwordLinks } = appWith(BOTH));
  admin = { accountId: await app.addAccount('admin@example.org', 'admin'), role: 'admin' };
  other = { accountId: await app.addAccount('other@example.org', 'admin'), role: 'admin' };
  ann = await app.addAccount('ann@example.org');
});

describe('[reset-link] a password from a link', () => {
  it('is the only one that works then, and nobody is signed in', async () => {
    await app.signIn('ann@example.org', app.password);
    const { token } = await make();
    expect(await choose(token)).toEqual({ ok: true, accountId: ann });
    expect(app.data.sessions.size).toBe(0);
    expect((await app.signIn('ann@example.org', app.password)).ok).toBe(false);
    expect((await app.signIn('ann@example.org', PASSWORD)).ok).toBe(true);
    expect(await choose(token)).toEqual(OVER);
  });

  it('has to be long enough, costs no work until then, and the link is kept', async () => {
    const { token } = await make();
    app.hasher.work = 0;
    const before = everything();
    expect(await choose(token, 'short')).toEqual({
      ...{ ok: false, reason: 'invalid' },
      problems: [{ field: 'password', message: expect.any(String) as unknown }],
    });
    app.hasher.isBusy = true;
    expect(await choose(token)).toEqual({ ok: false, reason: 'wait', seconds: 5 });
    app.hasher.isBusy = false;
    expect(app.hasher.work).toBe(0);
    expect(everything()).toBe(before);
    expect((await choose(token)).ok).toBe(true);
    expect(app.hasher.work).toBe(1);
  });

  it('costs no work without a link that works, and says nothing about the words', async () => {
    const { token } = await make();
    await choose(token);
    app.hasher.work = 0;
    for (const words of [PASSWORD, 'short']) expect(await choose(token, words)).toEqual(OVER);
    expect(app.hasher.work).toBe(0);
  });

  it('comes from no link for something else, and no such link is shown', async () => {
    const by = { admin, sendsMail: false };
    const invited = await links.make({ purpose: 'invitation', email: 'new@example.org', by });
    const others: readonly LinkPurpose[] = ['first-password', 'other-service'];
    const made = [invited];
    for (const purpose of others) {
      made.push(await links.make({ purpose, accountId: ann, by } as Parameters<Links['make']>[0]));
    }
    const before = everything();
    for (const [index, each] of made.entries()) {
      if (!each.ok) throw new Error(each.reason);
      expect(await choose(tokenIn(each.link))).toEqual(OVER);
      expect((await look(tokenIn(each.link))).ok).toBe(index === 0);
    }
    expect(everything()).toBe(before);
  });

  it('is refused as if the link were over when the password goes away while it is used', async () => {
    const { token } = await make();
    const { linkRepository } = app;
    const use = linkRepository.use.bind(linkRepository);
    linkRepository.use = (hash, decide) =>
      use(hash, (found) => {
        const decided = decide(found);
        // After everything was looked at, so that only the change itself can notice.
        app.data.logins.delete('ann@example.org');
        return decided;
      });
    expect(await choose(token)).toEqual(OVER);
    expect(app.data.logins.has('ann@example.org')).toBe(false);
  });
});

describe('[reset-link] who gets a link', () => {
  it('is another account that is active and has a password, for an admin only', async () => {
    const before = everything();
    expect(await passwordLinks.make({ accountId: ann, role: 'user' }, ann)).toEqual(NOT_ALLOWED);
    // Not whoever asks. They have to know the old one.
    expect(await passwordLinks.make(admin, admin.accountId)).toEqual({
      ...{ ok: false, reason: 'own-account' },
    });
    const nobody = 'b1e0a4d2-6c5f-4e1b-9a37-c2d3e4f5a6b7' as AccountId;
    const refused = (reason: string) => ({ ok: false, reason });
    expect(await passwordLinks.make(admin, nobody)).toEqual(refused('no-such-account'));
    expect(everything()).toBe(before);
    app.data.logins.delete('ann@example.org');
    expect(await passwordLinks.make(admin, ann)).toEqual(refused('no-password'));
    expect(
      await appWith({ password: false, service: SERVICE }).passwordLinks.make(admin, ann),
    ).toEqual(NO_PASSWORDS);
    expect(app.data.links.size).toBe(0);
  });

  it('is another admin too, also when that one made a link for the first', async () => {
    const one = await make(other.accountId, admin);
    const two = await make(admin.accountId, other);
    expect((await choose(one.token)).ok).toBe(true);
    expect((await choose(two.token)).ok).toBe(true);
    expect(app.data.accounts.get(other.accountId)?.role).toBe('admin');
  });
});

describe('[reset-link] what admins see of the open ones', () => {
  it('is the last one for each account, until when it works, and no other link', async () => {
    await links.make({
      purpose: 'first-password',
      accountId: ann,
      by: { admin, sendsMail: false },
    });
    await make();
    const { id, endsAt } = await make();
    const second = await make(other.accountId);
    const open = async () => {
      const found = await passwordLinks.open(admin);
      return found.ok ? new Map(found.of) : found.reason;
    };
    expect(endsAt).toEqual(new Date(app.clock.now().getTime() + DAY));
    expect(await open()).toEqual(
      new Map([
        [ann, { id, endsAt }],
        [other.accountId, { id: second.id, endsAt }],
      ]),
    );
    expect(await passwordLinks.withdraw(admin, second.id)).toEqual({ ok: true });
    expect(await open()).toEqual(new Map([[ann, { id, endsAt }]]));
    app.clock.advanceMs(DAY);
    expect(await open()).toEqual(new Map());
    expect(await passwordLinks.open({ accountId: ann, role: 'user' })).toEqual(NOT_ALLOWED);
    const byAnn = await passwordLinks.withdraw({ accountId: ann, role: 'user' }, id);
    expect(byAnn).toEqual(NOT_ALLOWED);
  });
});

describe('[reset-link] looking at a link', () => {
  it('says whose password it is, and changes nothing', async () => {
    const { token } = await make();
    const before = everything();
    for (let count = 0; count < 30; count += 1) {
      expect(await look(token)).toEqual({
        ok: true,
        link: { purpose: 'new-password', displayName: 'Ann Example', email: 'ann@example.org' },
      });
    }
    expect(everything()).toBe(before);
  });
});
