import {
  LINK_PURPOSES,
  LINK_RULES,
  type LinkId,
  type LinkPurpose,
  type Secret,
} from '@unlisted/core';
import type { Account, AuditDetails, WaysToSignIn } from '@unlisted/core';
import { FakeServiceAuthProvider, SERVICE, linksToMake } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accountHarnesses,
  ann,
  ben,
  cas,
  entry,
  firstPassword,
  local,
  refusedEntry,
  session,
  type AccountHarness,
} from '../accounts/test-support.js';
import { BOTH, OVER, admin, linksOn, tokens } from './test-support.js';

const [HOUR, DAY] = [3_600_000, 86_400_000];
const RULES = { adminGroup: 'admins', userGroup: 'users' } as const;
const samples = linksToMake({ admin, accountId: ben, email: 'new@example.org' });

const forAccount = LINK_PURPOSES.filter((purpose) => LINK_RULES[purpose].for !== 'address');
const fromAdmin = LINK_PURPOSES.filter((purpose) => 'admin' in LINK_RULES[purpose].lastsMs);
const withPassword = LINK_PURPOSES.filter((purpose) => LINK_RULES[purpose].needsPasswords);

interface Made {
  readonly id: LinkId;
  readonly token: Secret;
}

describe.each(accountHarnesses())('[links] links that work once: %s', (_name, create) => {
  let harness: AccountHarness;
  let on: ReturnType<typeof linksOn>;
  beforeEach(async () => {
    harness = await create();
    on = linksOn(harness.links, harness.clock);
    // Ann makes the links, Ben has them, and Cas is there so that Ann is not the last admin.
    await harness.accounts.addLocal(local(ann, { role: 'admin' }), entry());
    await harness.accounts.addLocal(local(ben), entry());
    await harness.accounts.addLocal(local(cas, { role: 'admin' }), entry());
  });
  afterEach(() => harness.close());

  const nameOfBen = async (): Promise<string | undefined> =>
    (await harness.accounts.find(ben))?.displayName;
  const makeAll = async (): Promise<ReadonlyMap<LinkPurpose, Made>> => {
    const made = new Map<LinkPurpose, Made>();
    for (const purpose of LINK_PURPOSES) made.set(purpose, await on.make(samples[purpose]));
    return made;
  };
  /** Which ones work, after it has tried to open and to use each one that does not. */
  const openOf = async (
    made: ReadonlyMap<LinkPurpose, Made>,
    ways: WaysToSignIn = BOTH,
  ): Promise<readonly LinkPurpose[]> => {
    const now = linksOn(harness.links, harness.clock, ways);
    const open: LinkPurpose[] = [];
    for (const [purpose, { token }] of made) {
      const looked = await now.look(token);
      if (looked.ok) open.push(purpose);
      else {
        expect(looked).toEqual(OVER);
        expect(await now.use(purpose, token, 'Too late')).toEqual(OVER);
      }
    }
    expect(await nameOfBen()).not.toBe('Too late');
    return open;
  };
  const fromService = (subject: string, more: object = {}) => ({
    ...new FakeServiceAuthProvider().person,
    ...{ subject, email: `${subject}@example.org`, groups: ['users'], ...more },
  });
  const comesIn = async (subject: string, more: object): Promise<unknown> =>
    harness.withRules(RULES, BOTH).accountFor(fromService(subject, more));
  /** The service is asked again about a session that is open, and says which groups they are in now. */
  const isAskedAbout = async (accountId: Account['id'], subject: string, group: string) => {
    await harness.connect(accountId, subject);
    const open = { ...session(subject, accountId), method: 'service' } as const;
    await harness.sessions.add({ ...open, refreshToken: 'sealed' }, entry());
    const stored = await harness.sessions.find(subject);
    const question = stored && (await harness.sessions.beginQuestion(stored));
    if (question === undefined) throw new Error('Expected a session to ask about');
    const answer = { ...question, accountId, refreshToken: 'sealed again' };
    const person = fromService(subject, { groups: [group] });
    expect(await harness.withRules(RULES, BOTH).follow(person, answer)).toBe(true);
  };
  const connects = async (accountId: Account['id'], subject: string, group: string) => {
    const connected = await harness
      .withRules(RULES, BOTH)
      .connect(
        fromService(subject, { groups: [group] }),
        { accountId, passwordHash: `hash-of-${subject}` },
        { withoutAdminRight: true },
      );
    expect(connected).toEqual({ ok: true });
  };
  const others = (ended: readonly LinkPurpose[]): readonly LinkPurpose[] =>
    LINK_PURPOSES.filter((purpose) => !ended.includes(purpose));

  /** Each way in which something else than the link itself ends it, and which ones that are. */
  const ends: readonly (readonly [string, readonly LinkPurpose[], () => Promise<unknown>])[] = [
    ['its account is disabled', forAccount, () => harness.accounts.disable(ben, BOTH, entry())],
    [
      'its account is disabled and then enabled again',
      forAccount,
      async () => {
        await harness.accounts.disable(ben, BOTH, entry());
        return harness.accounts.enable(ben, entry());
      },
    ],
    [
      'an admin makes its account an admin',
      forAccount,
      () => harness.accounts.setRole(ben, 'admin', BOTH, entry()),
    ],
    [
      'the sign-in service makes its account an admin',
      forAccount,
      async () => {
        await harness.connect(ben, 'ben');
        return comesIn('ben', { groups: ['admins'] });
      },
    ],
    [
      'an admin sets a password for its account',
      forAccount,
      () => harness.accounts.setPassword(ben, 'next', entry()),
    ],
    [
      'its account is connected with the sign-in service',
      ['other-service'],
      () =>
        harness
          .withRules(RULES, BOTH)
          .connect(
            fromService('ben'),
            { accountId: ben, passwordHash: 'hash-of-ben' },
            { withoutAdminRight: false },
          ),
    ],
    [
      'the admin who made it is disabled',
      fromAdmin,
      () => harness.accounts.disable(ann, BOTH, entry()),
    ],
    [
      'the admin who made it is disabled and then enabled again',
      fromAdmin,
      async () => {
        await harness.accounts.disable(ann, BOTH, entry());
        return harness.accounts.enable(ann, entry());
      },
    ],
    [
      'the admin who made it is none any more',
      fromAdmin,
      () => harness.accounts.setRole(ann, 'user', BOTH, entry()),
    ],
    [
      'the admin who made it is none for a while',
      fromAdmin,
      async () => {
        await harness.accounts.setRole(ann, 'user', BOTH, entry());
        return harness.accounts.setRole(ann, 'admin', BOTH, entry());
      },
    ],
    [
      'the sign-in service takes the right from the admin who made it',
      fromAdmin,
      async () => {
        await harness.connect(ann, 'ann');
        return comesIn('ann', { groups: ['users'] });
      },
    ],
    [
      'the sign-in service lets the admin who made it in no more',
      fromAdmin,
      async () => {
        await harness.connect(ann, 'ann');
        return comesIn('ann', { groups: [] });
      },
    ],
    [
      'the service makes its account an admin while it is open',
      forAccount,
      () => isAskedAbout(ben, 'ben', 'admins'),
    ],
    [
      'the service takes the right from the admin who made it while they are signed in',
      fromAdmin,
      () => isAskedAbout(ann, 'ann', 'users'),
    ],
    [
      'its account becomes an admin by being connected',
      forAccount,
      () => connects(ben, 'ben', 'admins'),
    ],
    [
      'the admin who made it gives the right up by being connected',
      fromAdmin,
      () => connects(ann, 'ann', 'users'),
    ],
  ];

  it.each(ends)('end when %s, and no others do', async (_how, ended, happens) => {
    const made = await makeAll();
    expect(await openOf(made)).toEqual(LINK_PURPOSES);
    await happens();
    expect(await openOf(made)).toEqual(others(ended));
  });

  it('end when the owner of the account changes the password', async () => {
    const made = await makeAll();
    const changed = await harness.accounts.changePassword({
      proven: { accountId: ben, passwordHash: 'hash-of-ben' },
      passwordHash: 'next',
      entry: entry(undefined, { action: 'password-changed', details: { account: ben } }),
      session: {
        session: { tokenHash: 'next', accountId: ben, method: 'local' },
        entry: entry(),
        over: undefined,
      },
    });
    expect(changed).toBe(true);
    expect(await openOf(made)).toEqual(others(forAccount));
  });

  it('end for an account from the sign-in service, with its first password and with another address', async () => {
    const { accounts, serviceAccounts } = harness;
    const of = async (subject: string, happens: (id: Account['id']) => Promise<unknown>) => {
      const came = await harness.withRules(RULES, BOTH).accountFor(fromService(subject));
      if (!came.ok) throw new Error(came.reason);
      const { accountId } = came;
      const theirs = linksToMake({ admin, accountId, email: 'new@example.org' });
      // There is no password that this one could replace.
      const refused = { ok: false, reason: 'no-password' };
      expect(await on.links.make(theirs['new-password'])).toEqual(refused);
      const made = new Map<LinkPurpose, Made>();
      for (const purpose of others(['new-password'])) {
        made.set(purpose, await on.make(theirs[purpose]));
      }
      expect(await openOf(made)).toEqual([...made.keys()]);
      await happens(accountId);
      expect(await openOf(made)).toEqual(others(forAccount));
      return accounts.find(accountId);
    };
    await of('dee', (id) => serviceAccounts.addFirstPassword(firstPassword(id, 'dee', 'first')));
    const moved = await of('eve', () => comesIn('eve', { email: 'eve.new@example.org' }));
    expect(moved).toMatchObject({ email: 'eve.new@example.org', addressKnownBy: 'service' });
  });

  it('end when the app is used without passwords, except for a move to another service', async () => {
    const made = await makeAll();
    const without: WaysToSignIn = { password: false, service: SERVICE };
    expect(await openOf(made, without)).toEqual(others(withPassword));
    expect(others(withPassword)).toEqual(['other-service']);
    // Until then it was only looked at. Once the app deletes them, they do not come back.
    expect(await openOf(made)).toEqual(LINK_PURPOSES);
    await linksOn(harness.links, harness.clock, without).links.removeOver();
    expect(await openOf(made)).toEqual(['other-service']);
  });

  it('end with their time, and count for nothing when they begin later than now', async () => {
    const made = await makeAll();
    harness.clock.advanceMs(DAY - 1);
    expect(await openOf(made)).toEqual(LINK_PURPOSES);
    harness.clock.advanceMs(1);
    expect(await openOf(made)).toEqual(['invitation']);
    harness.clock.advanceMs(6 * DAY);
    expect(await openOf(made)).toEqual([]);
    harness.clock.advanceMs(-7 * DAY - HOUR);
    expect(await openOf(made)).toEqual([]);
  });

  it('end with a newer one for the same, and with no other', async () => {
    const made = await makeAll();
    const ofCas = linksToMake({ admin, accountId: cas, email: 'other@example.org' });
    for (const purpose of LINK_PURPOSES) await on.make(ofCas[purpose]);
    expect(await openOf(made)).toEqual(LINK_PURPOSES);
    for (const [index, purpose] of LINK_PURPOSES.entries()) {
      const email = 'NEW@example.org';
      const again = linksToMake({ admin, accountId: ben, email })[purpose];
      const newer = await on.make(again);
      expect(await openOf(made)).toEqual(LINK_PURPOSES.slice(index + 1));
      expect((await on.look(newer.token)).ok).toBe(true);
    }
  });

  it('end when an admin withdraws them, each by itself', async () => {
    const made = await makeAll();
    for (const [index, purpose] of LINK_PURPOSES.entries()) {
      const id = made.get(purpose)?.id;
      if (id === undefined) throw new Error('Expected a link');
      expect(await on.links.withdraw({ accountId: cas, role: 'admin' }, id)).toEqual({ ok: true });
      expect(await openOf(made)).toEqual(LINK_PURPOSES.slice(index + 1));
    }
  });

  it('stay when somebody withdraws them who is no active admin any more', async () => {
    const { id, token } = await on.make(samples['new-password']);
    // What the page knew of them is from before.
    const before = (accountId: Account['id']) => ({ accountId, role: 'admin' }) as const;
    const refused = { ok: false, reason: 'not-allowed' };
    expect(await on.links.withdraw(before(nobodyYet), id)).toEqual(refused);
    await harness.accounts.setRole(cas, 'user', BOTH, entry());
    expect(await on.links.withdraw(before(cas), id)).toEqual(refused);
    await harness.accounts.setRole(cas, 'admin', BOTH, entry());
    await harness.accounts.disable(cas, BOTH, entry());
    expect(await on.links.withdraw(before(cas), id)).toEqual(refused);
    expect((await on.look(token)).ok).toBe(true);
    expect(await details('link-withdrawn-from-account')).toEqual([]);
    await harness.accounts.enable(cas, entry());
    expect(await on.links.withdraw(before(cas), id)).toEqual({ ok: true });
  });

  const details = async (action: string): Promise<readonly AuditDetails[]> =>
    (await harness.entries()).filter((each) => each.action === action).map((each) => each.details);

  it.each(LINK_PURPOSES)('let one of many through at the same moment: %s', async (purpose) => {
    const { id, token } = await on.make(samples[purpose]);
    const names = Array.from({ length: 8 }, (_, index) => `Name ${String(index)}`);
    const answers = await Promise.all(names.map((name) => on.use(purpose, token, name)));
    const winner = names.filter((_, index) => answers[index]?.ok === true);
    expect(winner).toHaveLength(1);
    expect(answers.filter((answer) => !answer.ok)).toEqual(Array(7).fill(OVER));
    expect(await nameOfBen()).toBe(winner[0]);
    expect(await details('link-used')).toEqual([{ link: id, account: ben, purpose }]);
    expect(await harness.links.list()).toEqual({ links: [], damaged: [] });
  });

  it.each(LINK_PURPOSES)('are used and change something in one step: %s', async (purpose) => {
    const { token } = await on.make(samples[purpose]);
    expect(await on.use(purpose, token, 'Refused', 'is refused')).toEqual({
      ...{ ok: false, reason: 'refused', why: 'made-up-reason' },
    });
    await expect(on.use(purpose, token, 'Failed', 'fails')).rejects.toThrow('The change failed');
    expect(await nameOfBen()).toBe('ben Example');
    expect(await details('link-used')).toEqual([]);
    expect(await on.use(purpose, token)).toEqual({ ok: true, accountId: ben });
    expect(await nameOfBen()).toBe('Changed');
  });

  it('leave everything as it was when the audit trail does not take the entry', async () => {
    const { id, token } = await on.make(samples['new-password']);
    const stored = await harness.links.list();
    const [found] = stored.links;
    if (found === undefined) throw new Error('Expected a link');
    const change = { accountId: ben, displayName: 'Changed', then: 'works' } as const;
    const tokenHash = tokens.hashOf(token);
    const wrong = refusedEntry();
    await expect(harness.links.use(tokenHash, () => ({ change, entry: wrong }))).rejects.toThrow();
    await expect(harness.links.withdraw(id, ann, () => wrong)).rejects.toThrow();
    const newer = { ...found.link, tokenHash: 'newer' };
    await expect(
      harness.links.add({ ...newer, id: 'newer' as LinkId }, wrong, () => undefined),
    ).rejects.toThrow();
    expect(await harness.links.list()).toEqual(stored);
    expect(await nameOfBen()).toBe('ben Example');
    expect((await on.look(token)).ok).toBe(true);
  });

  it('are listed with the newest first, without what nobody may see', async () => {
    const made: LinkPurpose[] = [];
    for (const purpose of LINK_PURPOSES) {
      await on.make(samples[purpose]);
      made.push(purpose);
      harness.clock.advanceMs(1000);
    }
    const listed = await on.links.list(admin);
    if (!listed.ok) throw new Error(listed.reason);
    expect(listed.damaged).toEqual([]);
    expect(listed.links.map(({ purpose }) => purpose)).toEqual(made.toReversed());
    expect(listed.links.at(-1)).toEqual({
      id: expect.any(String) as unknown,
      ...{ purpose: 'invitation', accountId: undefined, email: 'new@example.org' },
      ...{ isSentByMail: false, madeBy: ann, isOpen: true },
      madeAt: new Date('2026-12-29T00:00:00Z'),
      endsAt: new Date('2027-01-05T00:00:00Z'),
    });
  });

  it('go by mail to an address for which the service vouched once, and that never goes back', async () => {
    const known = async (id: Account['id']) => (await harness.accounts.find(id))?.addressKnownBy;
    expect(await known(ben)).toBe('admin');
    await harness.addServiceAdmin(nobodyYet, SERVICE);
    expect(await known(nobodyYet)).toBe('nobody');
    const came = async (subject: string, emailVerified: boolean) => {
      const answer = await harness
        .withRules(RULES, BOTH)
        .accountFor(fromService(subject, { emailVerified }));
      if (!answer.ok) throw new Error(answer.reason);
      return known(answer.accountId);
    };
    expect(await came('dee', false)).toBe('nobody');
    expect(await came('dee', true)).toBe('service');
    expect(await came('dee', false)).toBe('service');
    expect(await came('eve', true)).toBe('service');
  });
});

const nobodyYet = '5d0f3c1e-2b7a-4e96-8c41-a9b8c7d6e5f4' as Account['id'];
