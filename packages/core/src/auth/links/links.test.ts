import {
  FakeLinkRepository,
  SERVICE,
  SignInSetup,
  linksToMake,
  type FakeAccountData,
} from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../access/authorise.js';
import { asAuditEntryId } from '../../audit/audit-entry.js';
import { Secret } from '../../credentials/secret.js';
import { asAccountId, type AccountId } from '../../ids.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import { DatabaseError } from '../../ports/database-error.js';
import { asLinkId } from '../../ports/link-repository.js';
import { LINK_PURPOSES, LINK_RULES, type LinkMaker, type LinkPurpose } from './link-rules.js';
import { Links, type LinkToMake, type OpenLink } from './links.js';

const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const OVER = { ok: false, reason: 'link-over' };
const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const FROM = '192.0.2.1';

/** Changes the name of an account, which is all that a link does here. */
interface NameChange {
  readonly accountId: AccountId;
  readonly displayName: string;
}
type Taken = 'name-taken';

function rename(data: FakeAccountData, { accountId, displayName }: NameChange): Taken | undefined {
  const account = data.accounts.get(accountId);
  if (account === undefined || displayName === 'Taken') return 'name-taken';
  data.accounts.set(accountId, { ...account, displayName });
  return undefined;
}

let app: SignInSetup;
let repository: FakeLinkRepository<NameChange, Taken>;
let links: Links<NameChange, Taken>;
let admin: Actor;
let ann: AccountId;
let samples: ReturnType<typeof linksToMake>;

const linksWith = (ways: WaysToSignIn, baseUrl = 'https://unlisted.example.org') => {
  const { tokens, ids, clock, timers, logger } = app;
  return new Links({ repository, tokens, ids, clock, timers, logger, ways, baseUrl });
};
const tokenIn = (link: Secret): Secret => new Secret(link.reveal().split('#')[1] ?? '');

async function made(asked: LinkToMake) {
  const result = await links.make(asked);
  if (!result.ok) throw new Error(`No link was made: ${result.reason}`);
  return { ...result, token: tokenIn(result.link) };
}
const renames =
  (displayName = 'Changed') =>
  ({ account }: OpenLink) => ({ accountId: account?.id ?? ann, displayName });
const use = (purpose: LinkPurpose, token: Secret, displayName?: string, from = FROM) =>
  links.use({ token, purpose, from }, renames(displayName));
/** The command is only for an admin. */
const byCommand = (): LinkToMake => ({
  ...{ purpose: 'new-password', accountId: admin.accountId, by: 'command' },
});
const nameOfAnn = () => app.data.accounts.get(ann)?.displayName;

beforeEach(async () => {
  app = new SignInSetup();
  repository = new FakeLinkRepository<NameChange, Taken>(app.data, rename);
  links = linksWith(BOTH);
  admin = { accountId: await app.addAccount('admin@example.org', 'admin'), role: 'admin' };
  ann = await app.addAccount('ann@example.org');
  samples = linksToMake({ admin, accountId: ann, email: 'new@example.org' });
  app.data.entries.length = 0;
});

describe('[links] a new link', () => {
  it.each(LINK_PURPOSES)(
    'for %s has the token after the #, and nothing else has it',
    async (purpose) => {
      const { link, token } = await made(samples[purpose]);
      expect(link.reveal()).toBe(`https://unlisted.example.org/link#${token.reveal()}`);
      expect(token.reveal()).toMatch(/^token-\d+$/);
      const [stored] = app.data.links.values();
      expect(stored?.tokenHash).toBe(app.tokens.hashOf(token));
      const everything = JSON.stringify([stored, app.data.entries, await links.list(admin)]);
      expect(everything).not.toContain(token.reveal());
      expect(app.logger.contains(token.reveal())).toBe(false);
      // Whoever logs the answer logs no token.
      expect(JSON.stringify(link)).not.toContain(token.reveal());
    },
  );

  it.each(['https://example.org/app', 'https://example.org/app/'])(
    'begins with the address from the settings: %s',
    async (baseUrl) => {
      links = linksWith(BOTH, baseUrl);
      const { link } = await made(samples.invitation);
      expect(link.reveal()).toMatch(/^https:\/\/example\.org\/app\/link#token-\d+$/);
    },
  );

  it('lasts as long as its purpose and its maker say', async () => {
    const lasts = async (asked: LinkToMake): Promise<number> =>
      (await made(asked)).endsAt.getTime() - app.clock.now().getTime();
    const forAnn = { purpose: 'new-password', accountId: ann } as const;
    expect({
      invitation: await lasts(samples.invitation),
      'from an admin': await lasts(samples['new-password']),
      'by mail': await lasts({ ...forAnn, by: 'visitor' }),
      'by command': await lasts(byCommand()),
      'first-password': await lasts(samples['first-password']),
      'other-service': await lasts(samples['other-service']),
      'sign-up': await lasts(samples['sign-up']),
      'changed-address': await lasts(samples['changed-address']),
    }).toEqual({
      invitation: 7 * DAY,
      'from an admin': DAY,
      'by mail': HOUR,
      'by command': HOUR,
      ...{ 'first-password': DAY, 'other-service': DAY, 'sign-up': DAY, 'changed-address': DAY },
    });
  });

  it('is in the audit trail with who made it, and without the address', async () => {
    const byMail = { admin, sendsMail: true };
    await made({ ...samples.invitation, by: byMail });
    await made(samples['sign-up']);
    await made(samples['new-password']);
    await made(byCommand());
    await made(samples['changed-address']);
    expect(
      app.data.entries.map(({ accountId, action, details }) => [accountId, action, details]),
    ).toEqual(
      [
        [admin.accountId, 'link-made', { purpose: 'invitation', how: 'by-mail' }],
        [undefined, 'link-made', { purpose: 'sign-up', how: 'by-mail' }],
        [
          admin.accountId,
          'link-made-for-account',
          { account: ann, purpose: 'new-password', how: 'by-hand' },
        ],
        [
          undefined,
          'link-made-for-account',
          { account: admin.accountId, purpose: 'new-password', how: 'by-command' },
        ],
        [
          ann,
          'link-made-for-account',
          { account: ann, purpose: 'changed-address', how: 'by-mail' },
        ],
      ].map(([who, action, details]) => [
        who,
        action,
        { ...(details as object), link: expect.any(String) as unknown },
      ]),
    );
    expect(JSON.stringify(app.data.entries)).not.toContain('example.org');
  });

  it.each(['invitation', 'new-password', 'first-password', 'other-service'] as const)(
    'for %s is not for somebody who is no admin',
    async (purpose) => {
      const noAdmin = {
        by: { admin: { accountId: ann, role: 'user' }, sendsMail: false },
      } as const;
      const refused = { ok: false, reason: 'not-allowed' };
      expect(await links.make({ ...samples[purpose], ...noAdmin })).toEqual(refused);
      // Who says to be one, and is not any more.
      const before = {
        by: { admin: { accountId: ann, role: 'admin' }, sendsMail: false },
      } as const;
      expect(await links.make({ ...samples[purpose], ...before })).toEqual(refused);
      expect(app.data.links.size).toBe(0);
      expect(app.data.entries).toEqual([]);
    },
  );

  it('is not made when it could not do anything', async () => {
    const by = { admin, sendsMail: false };
    const why = async (asked: LinkToMake) => {
      const result = await links.make(asked);
      return result.ok || result.reason;
    };
    expect(await why({ purpose: 'invitation', email: 'not an address', by })).toBe('no-address');
    expect(await why({ purpose: 'invitation', email: 'Ann@Example.org', by })).toBe(
      'address-has-account',
    );
    expect(
      await why({
        purpose: 'changed-address',
        accountId: ann,
        email: 'admin@example.org',
        by: 'owner',
      }),
    ).toBe('address-has-account');
    const stranger = asAccountId('nobody');
    expect(await why({ purpose: 'new-password', accountId: stranger, by })).toBe('no-such-account');
    await app.accountRepository.disable(ann, BOTH, entryFor(ann));
    expect(await why({ purpose: 'new-password', accountId: ann, by })).toBe('account-not-active');
    links = linksWith({ password: false, service: SERVICE });
    for (const purpose of LINK_PURPOSES.filter((each) => LINK_RULES[each].needsPasswords)) {
      expect(await why(samples[purpose])).toBe('passwords-off');
    }
  });

  it('goes by mail only to an address that somebody vouches for', async () => {
    const account = app.data.accounts.get(ann);
    if (account === undefined) throw new Error('Expected Ann');
    const reasonFor = async (asked: LinkToMake) => {
      const result = await links.make(asked);
      return result.ok ? 'made' : result.reason;
    };
    const byMail = { by: { admin, sendsMail: true } };
    const forAnn = { purpose: 'new-password', accountId: ann } as const;
    for (const addressKnownBy of ['link', 'admin', 'service', 'operator'] as const) {
      app.data.accounts.set(ann, { ...account, addressKnownBy });
      expect(await reasonFor({ ...forAnn, by: 'visitor' })).toBe('made');
    }
    app.data.accounts.set(ann, { ...account, addressKnownBy: 'nobody' });
    for (const purpose of ['new-password', 'first-password', 'other-service'] as const) {
      expect(await reasonFor({ ...samples[purpose], ...byMail })).toBe('address-not-known');
      expect(await reasonFor(samples[purpose])).toBe('made');
    }
    expect(await reasonFor({ ...forAnn, by: 'visitor' })).toBe('address-not-known');
    const ofAdmin = app.data.accounts.get(admin.accountId);
    if (ofAdmin === undefined) throw new Error('Expected the admin');
    app.data.accounts.set(admin.accountId, { ...ofAdmin, addressKnownBy: 'nobody' });
    expect(await reasonFor(byCommand())).toBe('made');
    // That one goes to the new address, which is what it has to show.
    expect(await reasonFor(samples['changed-address'])).toBe('made');
  });

  it('from the command is only for an active admin with a password at that moment', async () => {
    const reasonFor = async (accountId: AccountId) => {
      const result = await links.make({ purpose: 'new-password', accountId, by: 'command' });
      return result.ok ? 'made' : result.reason;
    };
    expect(await reasonFor(ann)).toBe('no-admin');
    expect(await reasonFor(asAccountId('nobody'))).toBe('no-such-account');
    const other = await app.addAccount('other@example.org', 'admin');
    expect(await reasonFor(other)).toBe('made');
    await app.accountRepository.disable(other, BOTH, entryFor(other));
    expect(await reasonFor(other)).toBe('account-not-active');
    app.data.logins.delete('admin@example.org');
    expect(await reasonFor(admin.accountId)).toBe('no-password');
  });

  it('ends the one before it for the same, whoever made them', async () => {
    const other = await app.addAccount('other@example.org', 'admin');
    const forAdmin = { purpose: 'new-password', accountId: admin.accountId } as const;
    const byMail: LinkToMake = { ...forAdmin, by: 'visitor' };
    const fromOther: LinkToMake = {
      ...forAdmin,
      by: { admin: { accountId: other, role: 'admin' }, sendsMail: false },
    };
    let last: Secret | undefined;
    for (const asked of [byMail, fromOther, byCommand(), byMail, byCommand()]) {
      const { token } = await made(asked);
      if (last !== undefined) expect(await links.look({ token: last, from: FROM })).toEqual(OVER);
      expect((await links.look({ token, from: FROM })).ok).toBe(true);
      last = token;
    }
  });
});

describe('[links] opening and using', () => {
  it.each(LINK_PURPOSES)(
    'opens %s as often as somebody likes, and uses it once',
    async (purpose) => {
      const { token, id, endsAt } = await made(samples[purpose]);
      const isForAccount = LINK_RULES[purpose].for !== 'address';
      app.data.entries.length = 0;
      for (let count = 0; count < 30; count += 1) {
        expect(await links.look({ token, from: FROM })).toEqual({
          ok: true,
          link: {
            purpose,
            account: isForAccount ? app.data.accounts.get(ann) : undefined,
            email: LINK_RULES[purpose].for === 'account' ? undefined : 'new@example.org',
            isSentByMail: purpose === 'sign-up' || purpose === 'changed-address',
            endsAt,
          },
        });
      }
      expect(app.data.entries).toEqual([]);
      expect(await use(purpose, token)).toEqual({ ok: true, accountId: ann });
      expect(nameOfAnn()).toBe('Changed');
      expect(app.data.entries).toEqual([
        expect.objectContaining({
          accountId: undefined,
          action: 'link-used',
          details: { link: id, account: ann, purpose },
        }),
      ]);
      expect(await use(purpose, token, 'Again')).toEqual(OVER);
      expect(await links.look({ token, from: FROM })).toEqual(OVER);
      expect(nameOfAnn()).toBe('Changed');
      // It signs nobody in.
      expect(app.data.sessions.size).toBe(0);
    },
  );

  it.each(LINK_PURPOSES)('uses %s for nothing else, and keeps it', async (purpose) => {
    const { token } = await made(samples[purpose]);
    for (const other of LINK_PURPOSES.filter((each) => each !== purpose)) {
      expect(await use(other, token, undefined, `192.0.2.${String(other.length)}`)).toEqual(OVER);
    }
    expect(nameOfAnn()).toBe('Ann Example');
    expect((await use(purpose, token)).ok).toBe(true);
  });

  it('keeps a link whose change is refused, says why, and counts that as a try that did not work', async () => {
    const { token } = await made(samples['new-password']);
    app.data.entries.length = 0;
    for (let count = 0; count < 10; count += 1) {
      expect(await use('new-password', token, 'Taken')).toEqual({
        ...{ ok: false, reason: 'refused', why: 'name-taken' },
      });
    }
    const wait = { ok: false, reason: 'wait', seconds: 60 };
    expect(await use('new-password', token, 'Taken')).toEqual(wait);
    expect(app.data.entries).toEqual([]);
    await app.timers.advance(60_000);
    expect((await use('new-password', token)).ok).toBe(true);
  });

  it('never uses the link of one account for another', async () => {
    const { token } = await made(samples['new-password']);
    const other = admin.accountId;
    await expect(
      // The account that is changed is the one that is compared, so nobody can name another one for the trail.
      links.use({ token, purpose: 'new-password', from: FROM }, () => ({
        ...{ accountId: other, displayName: 'Changed' },
      })),
    ).rejects.toThrow('This link is for another account');
    expect(app.data.accounts.get(other)?.displayName).toBe('Ann Example');
    expect((await links.look({ token, from: FROM })).ok).toBe(true);
  });

  it('stops somebody who tries many tokens, and logs that once an hour without any', async () => {
    const wrong = (count: number) =>
      links.look({ token: new Secret(`marker-${String(count)}`), from: FROM });
    for (let count = 0; count < 10; count += 1) expect(await wrong(count)).toEqual(OVER);
    const { token } = await made(samples.invitation);
    const wait = { ok: false, reason: 'wait', seconds: 60 };
    expect(await wrong(11)).toEqual(wait);
    expect(await links.look({ token, from: FROM })).toEqual(wait);
    expect(await use('invitation', token)).toEqual(wait);
    expect((await links.look({ token, from: '192.0.2.2' })).ok).toBe(true);
    const lines = () => app.logger.entries.filter(({ message }) => message.includes('link'));
    expect(lines()).toEqual([expect.objectContaining({ fields: { problemCode: 'SIGNIN-18' } })]);
    expect(app.logger.contains('marker')).toBe(false);
    expect(app.logger.contains(FROM)).toBe(false);
    await app.timers.advance(HOUR);
    await wrong(12);
    expect(lines()).toHaveLength(2);
  });

  it('says that something failed when what the link changes is damaged, and keeps the link', async () => {
    class DamagedAccountError extends DatabaseError {
      readonly place = 'account.role';
    }
    const { token } = await made(samples['new-password']);
    const works = repository.use.bind(repository);
    repository.use = () => Promise.reject(new DamagedAccountError('An account cannot be read'));
    await expect(use('new-password', token)).rejects.toThrow('An account cannot be read');
    repository.use = works;
    expect((await use('new-password', token)).ok).toBe(true);
  });

  it('looks again in the step that uses it whether it is still open', async () => {
    const { token, endsAt } = await made(samples['new-password']);
    const uses = repository.use.bind(repository);
    // Its time ends after the first look, and before the step.
    repository.use = (...step) => {
      app.clock.advanceMs(endsAt.getTime() - app.clock.now().getTime());
      return uses(...step);
    };
    expect(await use('new-password', token)).toEqual(OVER);
    expect(nameOfAnn()).toBe('Ann Example');
  });

  it('does not count a failure of the database as a wrong token', async () => {
    const { token } = await made(samples.invitation);
    const works = repository.find.bind(repository);
    repository.find = () => Promise.reject(new Error('The database is away'));
    for (let count = 0; count < 30; count += 1) {
      await expect(links.look({ token, from: FROM })).rejects.toThrow('The database is away');
    }
    repository.find = works;
    expect((await links.look({ token, from: FROM })).ok).toBe(true);
  });
});

describe('[links] the time of a link', () => {
  const makers: readonly (readonly [LinkPurpose, LinkMaker])[] = LINK_PURPOSES.flatMap((purpose) =>
    (Object.keys(LINK_RULES[purpose].lastsMs) as LinkMaker[]).map(
      (maker) => [purpose, maker] as const,
    ),
  );
  const askedBy = (purpose: LinkPurpose, maker: LinkMaker): LinkToMake => {
    if (maker === 'command') return byCommand();
    return purpose === 'new-password' && maker === 'visitor'
      ? { purpose, accountId: ann, by: maker }
      : samples[purpose];
  };

  it.each(makers)('for %s from %s ends to the millisecond', async (purpose, maker) => {
    const { token, endsAt } = await made(askedBy(purpose, maker));
    const left = endsAt.getTime() - app.clock.now().getTime();
    app.clock.advanceMs(left - 1);
    expect((await links.look({ token, from: FROM })).ok).toBe(true);
    app.clock.advanceMs(1);
    expect(await links.look({ token, from: FROM })).toEqual(OVER);
    expect(await use(purpose, token)).toEqual(OVER);
    expect(nameOfAnn()).toBe('Ann Example');
  });

  it.each(LINK_PURPOSES)('for %s does not count when it begins later than now', async (purpose) => {
    const { token } = await made(samples[purpose]);
    app.clock.advanceMs(-5 * MINUTE);
    expect((await links.look({ token, from: FROM })).ok).toBe(true);
    app.clock.advanceMs(-1);
    expect(await links.look({ token, from: FROM })).toEqual(OVER);
    expect(await use(purpose, token)).toEqual(OVER);
  });

  it.each(makers)(
    'for %s from %s is never longer than that, whatever is stored',
    async (purpose, maker) => {
      const { token, endsAt } = await made(askedBy(purpose, maker));
      for (const [hash, link] of app.data.links) {
        app.data.links.set(hash, { ...link, endsAt: new Date(endsAt.getTime() + 365 * DAY) });
      }
      app.clock.advanceMs(endsAt.getTime() - app.clock.now().getTime());
      expect(await links.look({ token, from: FROM })).toEqual(OVER);
    },
  );
});

describe('[links] what admins do with links', () => {
  it('lists them with whether they work, and only for an admin', async () => {
    for (const purpose of LINK_PURPOSES) await made(samples[purpose]);
    const listed = await links.list(admin);
    if (!listed.ok) throw new Error(listed.reason);
    expect(listed.links.map(({ purpose, isOpen }) => [purpose, isOpen])).toEqual(
      LINK_PURPOSES.toReversed().map((purpose) => [purpose, true]),
    );
    app.clock.advanceMs(DAY);
    const later = await links.list(admin);
    expect(
      later.ok && later.links.filter(({ isOpen }) => isOpen).map(({ purpose }) => purpose),
    ).toEqual(['invitation']);
    expect(await links.list({ accountId: ann, role: 'user' })).toEqual({
      ...{ ok: false, reason: 'not-allowed' },
    });
  });

  it.each(LINK_PURPOSES)('withdraw one for %s, with an entry and no address', async (purpose) => {
    const { id, token } = await made(samples[purpose]);
    app.data.entries.length = 0;
    expect(await links.withdraw(admin, id)).toEqual({ ok: true });
    expect(await links.look({ token, from: FROM })).toEqual(OVER);
    expect(await use(purpose, token)).toEqual(OVER);
    const isForAccount = LINK_RULES[purpose].for !== 'address';
    expect(app.data.entries).toEqual([
      expect.objectContaining({
        accountId: admin.accountId,
        action: isForAccount ? 'link-withdrawn-from-account' : 'link-withdrawn',
        details: { link: id, purpose, ...(isForAccount ? { account: ann } : {}) },
      }),
    ]);
    const gone = { ok: false, reason: 'no-such-link' };
    expect(await links.withdraw(admin, id)).toEqual(gone);
    expect(await links.withdraw(admin, asLinkId('never'))).toEqual(gone);
    expect(app.data.entries).toHaveLength(1);
  });

  it('withdraws nothing for somebody who is no admin, or not any more', async () => {
    const { id, token } = await made(samples.invitation);
    for (const role of ['user', 'admin'] as const) {
      expect(await links.withdraw({ accountId: ann, role }, id)).toEqual({
        ...{ ok: false, reason: 'not-allowed' },
      });
    }
    expect((await links.look({ token, from: FROM })).ok).toBe(true);
  });

  it('deletes what ran out 7 days ago, and keeps the rest', async () => {
    for (const purpose of LINK_PURPOSES) await made(samples[purpose]);
    app.clock.advanceMs(8 * DAY - 1);
    expect(await links.removeOver()).toBe(0);
    app.clock.advanceMs(1);
    expect(await links.removeOver()).toBe(5);
    app.clock.advanceMs(6 * DAY);
    expect(await links.removeOver()).toBe(1);
    expect(app.data.links.size).toBe(0);
  });

  it('deletes those that need a password while there is none, so that they never come back', async () => {
    const tokens = new Map<LinkPurpose, Secret>();
    for (const purpose of LINK_PURPOSES) tokens.set(purpose, (await made(samples[purpose])).token);
    const without = linksWith({ password: false, service: SERVICE });
    for (const [purpose, token] of tokens) {
      const answer = await without.look({ token, from: FROM });
      expect([purpose, answer.ok]).toEqual([purpose, purpose === 'other-service']);
    }
    expect(await without.removeOver()).toBe(5);
    expect([...app.data.links.values()].map(({ purpose }) => purpose)).toEqual(['other-service']);
  });
});

function entryFor(account: AccountId) {
  return {
    ...{ id: asAuditEntryId(app.ids.newId()), personId: undefined, accountId: undefined },
    action: 'account-disabled' as const,
    details: { account },
  };
}
