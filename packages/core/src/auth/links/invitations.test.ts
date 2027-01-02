import { SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../access/authorise.js';
import { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import { Invitations } from './invitations.js';
import { Links } from './links.js';

const DAY = 86_400_000;
const OVER = { ok: false, reason: 'link-over' };
const NO_PASSWORDS = { ok: false, reason: 'passwords-off' };
const NOT_ALLOWED = { ok: false, reason: 'not-allowed' };
const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const ONLY_SERVICE: WaysToSignIn = { password: false, service: SERVICE };
const FROM = '192.0.2.1';
const NEW = 'New@Example.org';
const PASSWORD = 'marker correct horse battery';

let app: SignInSetup;
let repository: SignInSetup['linkRepository'];
let links: Links;
let invitations: Invitations;
let admin: Actor;
let ann: AccountId;

function appWith(ways: WaysToSignIn): { links: Links; invitations: Invitations } {
  const { tokens, ids, clock, timers, logger, hasher } = app;
  const baseUrl = 'https://unlisted.example.org';
  const made = new Links({ repository, tokens, ids, clock, timers, logger, ways, baseUrl });
  return { links: made, invitations: new Invitations({ links: made, hasher, ids, logger, ways }) };
}

async function invited(email = NEW) {
  const made = await invitations.make(admin, email);
  if (!made.ok) throw new Error(`No link was made: ${made.reason}`);
  return { ...made, token: new Secret(made.link.reveal().split('#')[1] ?? '') };
}
const accept = (token: Secret, more: { displayName?: string; password?: string } = {}) =>
  invitations.accept({
    ...{ token, from: FROM, displayName: more.displayName ?? ' Nele Example ' },
    password: new Secret(more.password ?? PASSWORD),
  });
const accounts = () => [...app.data.accounts.values()];
const everything = () =>
  JSON.stringify([accounts(), [...app.data.logins], app.data.entries, [...app.data.links]]);

beforeEach(async () => {
  app = new SignInSetup();
  repository = app.linkRepository;
  ({ links, invitations } = appWith(BOTH));
  admin = { accountId: await app.addAccount('admin@example.org', 'admin'), role: 'admin' };
  ann = await app.addAccount('ann@example.org');
  app.data.entries.length = 0;
});

describe('[invitation] an account from a link', () => {
  it('has the address of the link, no admin right and nobody to look after, and signs in', async () => {
    const { token, id } = await invited();
    app.data.entries.length = 0;
    const added = await accept(token);
    if (!added.ok) throw new Error(added.reason);
    expect(app.data.accounts.get(added.accountId)).toEqual({
      ...{ id: added.accountId, displayName: 'Nele Example', email: NEW },
      ...{ role: 'user', status: 'active', addressKnownBy: 'admin' },
    });
    expect(app.data.entries).toEqual([
      expect.objectContaining({
        accountId: undefined,
        action: 'link-used',
        details: { link: id, account: added.accountId, purpose: 'invitation' },
      }),
    ]);
    // Nobody is signed in by it. They sign in like everybody.
    expect(app.data.sessions.size).toBe(0);
    expect((await app.signIn('new@example.org', PASSWORD)).ok).toBe(true);
  });

  it('has an address that the link has shown only when the link went there by mail', async () => {
    const made = await links.make({
      purpose: 'invitation',
      email: NEW,
      by: { admin, sendsMail: true },
    });
    if (!made.ok) throw new Error(made.reason);
    const added = await accept(new Secret(made.link.reveal().split('#')[1] ?? ''));
    if (!added.ok) throw new Error(added.reason);
    expect(app.data.accounts.get(added.accountId)?.addressKnownBy).toBe('link');
  });

  it('is made once, also when two use the link at the same moment', async () => {
    const { token } = await invited();
    const answers = await Promise.all([accept(token), accept(token, { displayName: 'Other' })]);
    expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
    expect(answers.filter(({ ok }) => !ok)).toEqual([OVER]);
    expect(accounts()).toHaveLength(3);
    const before = everything();
    expect(await accept(token)).toEqual(OVER);
    expect(await invitations.look({ token, from: FROM })).toEqual(OVER);
    expect(everything()).toBe(before);
  });

  it('asks for a name and a long password, says what is missing, and keeps the link', async () => {
    const { token } = await invited();
    const before = everything();
    const refused = await accept(token, { displayName: ' ', password: 'short' });
    expect(refused).toEqual({
      ...{ ok: false, reason: 'invalid' },
      problems: [
        { field: 'displayName', message: expect.any(String) as unknown },
        { field: 'password', message: expect.any(String) as unknown },
      ],
    });
    expect(app.hasher.work).toBe(2);
    expect(everything()).toBe(before);
    expect((await accept(token)).ok).toBe(true);
  });

  it('says to wait when too many others do, and keeps the link', async () => {
    const { token } = await invited();
    app.hasher.isBusy = true;
    expect(await accept(token)).toEqual({ ok: false, reason: 'wait', seconds: 5 });
    app.hasher.isBusy = false;
    expect((await accept(token)).ok).toBe(true);
  });
});

describe('[invitation] an address that got an account in between', () => {
  it('is not taken over, the account stays as it is, and the link works once it is free', async () => {
    const { token } = await invited();
    const other = await app.addAccount('new@example.org');
    const before = everything();
    expect(await accept(token)).toEqual({ ok: false, reason: 'address-has-account' });
    expect(everything()).toBe(before);
    expect((await app.signIn('new@example.org')).ok).toBe(true);
    expect((await app.signIn('new@example.org', PASSWORD)).ok).toBe(false);
    expect(app.logger.entries).toContainEqual({
      level: 'info',
      message:
        'An invitation made no account: one with its address is there already. Nothing was changed',
      fields: {},
    });
    app.data.logins.clear();
    app.data.accounts.delete(other);
    expect((await accept(token)).ok).toBe(true);
  });

  it('costs a password ten times at most, then a wait, and one line in the log an hour', async () => {
    const { token } = await invited();
    await app.addAccount('new@example.org');
    app.hasher.work = 0;
    for (let count = 0; count < 10; count += 1) {
      expect(await accept(token)).toEqual({ ok: false, reason: 'address-has-account' });
    }
    const wait = { ok: false, reason: 'wait', seconds: 60 };
    expect(await accept(token)).toEqual(wait);
    expect(await invitations.look({ token, from: FROM })).toEqual(wait);
    expect(app.hasher.work).toBe(10);
    const lines = () => app.logger.entries.filter(({ message }) => /made no account/.test(message));
    expect(lines()).toHaveLength(1);
    await app.timers.advance(60 * 60_000);
    expect(await accept(token)).toEqual({ ok: false, reason: 'address-has-account' });
    expect(lines()).toHaveLength(2);
  });

  it('is not taken over either when the account came from the sign-in service', async () => {
    const { token } = await invited();
    const account = app.data.accounts.get(ann);
    if (account === undefined) throw new Error('Expected Ann');
    app.data.logins.delete('ann@example.org');
    app.data.accounts.set(ann, { ...account, email: 'NEW@example.org' });
    const before = everything();
    expect(await accept(token)).toEqual({ ok: false, reason: 'address-has-account' });
    expect(everything()).toBe(before);
  });
});

describe('[invitation] a link that does nothing', () => {
  const over: readonly (readonly [string, (token: Secret) => unknown])[] = [
    ['was used', (token) => accept(token)],
    [
      'ran out',
      () => {
        app.clock.advanceMs(7 * DAY);
      },
    ],
    [
      'was withdrawn',
      async () => {
        const [link] = app.data.links.values();
        if (link !== undefined) await invitations.withdraw(admin, link.id);
      },
    ],
    [
      'never was there',
      () => {
        app.data.links.clear();
      },
    ],
    [
      'is from somebody who is no admin any more',
      () => {
        const account = app.data.accounts.get(admin.accountId);
        if (account) app.data.accounts.set(admin.accountId, { ...account, role: 'user' });
      },
    ],
  ];

  it.each(over)('has one answer when it %s', async (_, end) => {
    const { token } = await invited();
    await end(token);
    app.hasher.work = 0;
    const before = accounts().length;
    expect(await invitations.look({ token, from: FROM })).toEqual(OVER);
    expect(await accept(token)).toEqual(OVER);
    // What was typed along with it says nothing either.
    expect(await accept(token, { displayName: '', password: 'x' })).toEqual(OVER);
    expect(app.hasher.work).toBe(0);
    expect(accounts()).toHaveLength(before);
  });

  it('is the same for one that is for something else', async () => {
    const made = await links.make({
      ...{ purpose: 'new-password', accountId: ann, by: { admin, sendsMail: false } },
    });
    if (!made.ok) throw new Error(made.reason);
    const token = new Secret(made.link.reveal().split('#')[1] ?? '');
    expect(await invitations.look({ token, from: FROM })).toEqual(OVER);
    expect(await accept(token)).toEqual(OVER);
    expect(accounts()).toHaveLength(2);
  });

  it('is counted, so that somebody who tries many has to wait', async () => {
    const wrong = new Secret('marker-of-a-stranger');
    for (let count = 0; count < 5; count += 1) {
      expect(await accept(wrong)).toEqual(OVER);
      expect(await invitations.look({ token: wrong, from: FROM })).toEqual(OVER);
    }
    const wait = { ok: false, reason: 'wait', seconds: 60 };
    expect(await accept(wrong)).toEqual(wait);
    const { token } = await invited();
    expect(await accept(token)).toEqual(wait);
    expect(await invitations.look({ token, from: FROM })).toEqual(wait);
    expect(app.logger.contains('marker')).toBe(false);
  });
});

describe('[invitation] while nobody signs in with a password', () => {
  it('is none, and an open one is refused too, before anything about it is looked at', async () => {
    const { token } = await invited();
    ({ links, invitations } = appWith(ONLY_SERVICE));
    const before = everything();
    repository.find = () => Promise.reject(new Error('Nothing was to be looked up'));
    expect(await invitations.make(admin, 'other@example.org')).toEqual(NO_PASSWORDS);
    expect(await invitations.look({ token, from: FROM })).toEqual(NO_PASSWORDS);
    expect(await accept(token)).toEqual(NO_PASSWORDS);
    expect(await accept(new Secret('never'))).toEqual(NO_PASSWORDS);
    expect(app.hasher.work).toBe(2);
    expect(everything()).toBe(before);
  });
});

describe('[invitation] looking at a link', () => {
  it('gives the address and nothing else, as often as somebody likes, and changes nothing', async () => {
    const { token } = await invited();
    const before = everything();
    for (let count = 0; count < 30; count += 1) {
      expect(await invitations.look({ token, from: FROM })).toEqual({ ok: true, email: NEW });
    }
    expect(everything()).toBe(before);
    expect(app.logger.entries).toEqual([]);
  });
});

describe('[invitation] the list for admins', () => {
  it('has the invitations, whether they work, and no other link', async () => {
    const first = await invited();
    await links.make({
      ...{ purpose: 'new-password', accountId: ann, by: { admin, sendsMail: false } },
    });
    app.clock.advanceMs(7 * DAY);
    const second = await invited('ben@example.org');
    expect(await invitations.list(admin)).toEqual({
      ok: true,
      damaged: [],
      invitations: [
        { id: second.id, email: 'ben@example.org', endsAt: second.endsAt, isOpen: true },
        { id: first.id, email: NEW, endsAt: first.endsAt, isOpen: false },
      ],
    });
  });

  it('has each link that cannot be read, because nobody knows what it is for', async () => {
    const { id, token } = await invited();
    for (const [hash, link] of app.data.links) {
      app.data.links.set(hash, { ...link, purpose: 'marker' as never });
    }
    expect(await invitations.list(admin)).toEqual({ ok: true, invitations: [], damaged: [{ id }] });
    expect(await accept(token)).toEqual(OVER);
    expect(await invitations.withdraw(admin, id)).toEqual({ ok: true });
    expect(await invitations.list(admin)).toEqual({ ok: true, invitations: [], damaged: [] });
  });

  it('is only for admins, as is making one and withdrawing it', async () => {
    const { id, token } = await invited();
    const before = everything();
    for (const role of ['user', 'admin'] as const) {
      const by = { accountId: ann, role };
      expect(await invitations.make(by, 'other@example.org')).toEqual(NOT_ALLOWED);
      expect(await invitations.withdraw(by, id)).toEqual(NOT_ALLOWED);
    }
    expect(await invitations.list({ accountId: ann, role: 'user' })).toEqual(NOT_ALLOWED);
    expect(everything()).toBe(before);
    expect((await invitations.look({ token, from: FROM })).ok).toBe(true);
  });

  it('says what is wrong with an address, and that it has an account', async () => {
    expect(await invitations.make(admin, 'not an address')).toEqual({
      ...{ ok: false, reason: 'invalid' },
      problems: [{ field: 'email', message: expect.any(String) as unknown }],
    });
    const taken = { ok: false, reason: 'address-has-account' };
    expect(await invitations.make(admin, ' Ann@Example.org')).toEqual(taken);
    expect(app.data.links.size).toBe(0);
  });
});
