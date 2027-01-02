import type { AccountId, NewAuditEntry, WaysToSignIn } from '@unlisted/core';
import { SERVICE } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PASSWORD_ONLY,
  accountHarnesses,
  ann,
  ben,
  cas,
  entry,
  idOf,
  local,
  nobody,
  refusedEntry,
  session,
  type AccountHarness,
} from './test-support.js';

const FORMER = 'https://former.example.org';
const BOTH: WaysToSignIn = { password: true, service: SERVICE };

/** An entry that says who did it. Its name is its id, if it has one. */
const by = (accountId: AccountId, name?: string): NewAuditEntry => entry(name, { accountId });

describe.each(accountHarnesses())('[admin-role] AccountRepository: %s', (_name, create) => {
  let harness: AccountHarness;
  beforeEach(async () => {
    harness = await create();
    await harness.accounts.addLocal(local(ann, { role: 'admin' }), entry());
  });
  afterEach(() => harness.close());

  const all = (who: AccountId, whom: AccountId) => {
    const { accounts } = harness;
    return [
      () => accounts.setRole(whom, 'admin', PASSWORD_ONLY, by(who, 'refused')),
      () => accounts.setRole(whom, 'user', PASSWORD_ONLY, by(who, 'refused')),
      () => accounts.disable(whom, PASSWORD_ONLY, by(who, 'refused')),
      () => accounts.enable(whom, by(who, 'refused')),
    ];
  };
  const refusedTo = async (who: AccountId, whom: AccountId): Promise<void> => {
    for (const change of all(who, whom)) expect(await change()).toBe('not-allowed');
  };

  describe('whoever asks', () => {
    it('is looked at again in the step: nobody, a user and a disabled admin change nothing', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ben, { role: 'admin' }), entry());
      await accounts.addLocal(local(cas), entry());
      await accounts.disable(ben, PASSWORD_ONLY, by(ann));
      const before = await accounts.all();
      for (const who of [ben, cas, nobody]) {
        // The same about somebody who is not there, so that nobody learns that.
        for (const whom of [ann, ben, cas, nobody]) await refusedTo(who, whom);
      }
      expect(await accounts.all()).toEqual(before);
      expect((await harness.entries()).map(({ id }) => id)).not.toContain(idOf('refused'));
    });

    it('is an admin at that moment, and is in the entry', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ben), entry());
      const details = { account: ben };
      const given = entry('given', { accountId: ann, action: 'admin-right-given', details });
      expect(await accounts.setRole(ben, 'admin', PASSWORD_ONLY, given)).toBe('changed');
      expect(await accounts.disable(ann, PASSWORD_ONLY, by(ben))).toBe('changed');
      expect(await accounts.enable(ann, by(ben))).toBe('changed');
      expect(await harness.entries()).toContainEqual({
        ...{ id: idOf('given'), accountId: ann, action: 'admin-right-given', details },
      });
    });

    it('is one of two who take the right from each other, and the other one is too late', async () => {
      const { accounts, sessions } = harness;
      for (const id of [ben, cas]) await accounts.addLocal(local(id, { role: 'admin' }), entry());
      await sessions.add(session('b', ben), entry());
      // A third admin is there, so it is not because of the last one.
      const answers = await Promise.all([
        accounts.disable(ben, PASSWORD_ONLY, by(ann)),
        accounts.disable(ann, PASSWORD_ONLY, by(ben)),
      ]);
      expect(answers.toSorted()).toEqual(['changed', 'not-allowed']);
      const isOut = answers[0] === 'changed';
      expect(await accounts.find(ben)).toMatchObject({ status: isOut ? 'disabled' : 'active' });
      expect((await sessions.find('b')) === undefined).toBe(isOut);
    });
  });

  describe('where the service decides', () => {
    it('keeps the role of whoever is connected with it, whatever else they have', async () => {
      const { accounts } = harness;
      await harness.addServiceAccount(ben, 'ben', 'ben@example.org');
      await accounts.addLocal(local(cas, { role: 'admin' }), entry());
      await harness.connect(cas, 'cas');
      const before = await accounts.all();
      for (const id of [ben, cas]) {
        for (const role of ['admin', 'user'] as const) {
          expect(await accounts.setRole(id, role, BOTH, by(ann, 'refused'), SERVICE)).toBe(
            'service-decides',
          );
        }
      }
      expect(await accounts.all()).toEqual(before);
      expect((await harness.entries()).map(({ id }) => id)).not.toContain(idOf('refused'));
      expect(await accounts.setRole(ben, 'admin', BOTH, by(ann))).toBe('changed');
    });

    it('says nothing about passwords, and about people of another service', async () => {
      const { accounts } = harness;
      await harness.addServiceAdmin(ben, FORMER);
      await accounts.addLocal(local(cas), entry());
      expect(await accounts.setRole(ben, 'user', BOTH, by(ann), SERVICE)).toBe('changed');
      expect(await accounts.setRole(cas, 'admin', BOTH, by(ann), SERVICE)).toBe('changed');
    });
  });

  it('enabling changes nothing without its entry', async () => {
    const { accounts } = harness;
    await accounts.addLocal(local(ben), entry());
    await accounts.disable(ben, PASSWORD_ONLY, by(ann));
    await expect(accounts.enable(ben, refusedEntry())).rejects.toThrow();
    expect(await accounts.find(ben)).toMatchObject({ status: 'disabled' });
  });

  it('all accounts come once each, with how each signs in', async () => {
    const { accounts } = harness;
    await harness.addServiceAdmin(ben, FORMER);
    await harness.connect(ben, 'ben');
    await accounts.addLocal(local(cas), entry());
    await harness.connect(cas, 'cas');
    await accounts.disable(cas, BOTH, entry());
    const found = (await accounts.all()).map(({ account, hasPassword, services }) => [
      ...[account.id, account.role, account.status],
      ...[hasPassword, services.toSorted()],
    ]);
    expect(found).toHaveLength(3);
    expect(found).toContainEqual([ann, 'admin', 'active', true, []]);
    expect(found).toContainEqual([ben, 'admin', 'active', false, [FORMER, SERVICE]]);
    expect(found).toContainEqual([cas, 'user', 'disabled', true, [SERVICE]]);
    expect((await accounts.all())[0]?.account).toEqual(
      await accounts.find((await accounts.all())[0]?.account.id ?? nobody),
    );
  });
});
