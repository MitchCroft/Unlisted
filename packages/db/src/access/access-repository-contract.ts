import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asAccountId, asPersonId } from '@unlisted/core';
import type { AccessRepository, AccountId, PersonId, PersonRight } from '@unlisted/core';

/** What the suite needs from one implementation: the repository, and a way to put data behind it. */
export interface AccessRepositoryHarness {
  readonly repository: AccessRepository;
  addPerson(personId: PersonId, owner: AccountId): Promise<void>;
  grant(personId: PersonId, accountId: AccountId, right: PersonRight): Promise<void>;
  /** For an account that was given a right on the person. */
  permit(personId: PersonId, accountId: AccountId, permission: string): Promise<void>;
  setStatus(accountId: AccountId, status: string): Promise<void>;
  removeAccount(accountId: AccountId): Promise<void>;
  close(): Promise<void>;
}

const alice = asAccountId('account-alice');
const bob = asAccountId('account-bob');
const carol = asAccountId('account-carol');
const first = asPersonId('person-1');
const second = asPersonId('person-2');

/** Accounts the suite uses. A harness with real foreign keys creates them first. */
export const CONTRACT_ACCOUNTS: readonly AccountId[] = [alice, bob, carol];

/** The behaviour every `AccessRepository` must have, whether a fake or a real database. */
export function describeAccessRepositoryContract(
  implementation: string,
  createHarness: () => Promise<AccessRepositoryHarness>,
): void {
  describe(`[isolation-rule-2] AccessRepository contract: ${implementation}`, () => {
    let harness: AccessRepositoryHarness | undefined;
    let repository: AccessRepository;

    beforeEach(async () => {
      harness = await createHarness();
      repository = harness.repository;
      await harness.addPerson(first, alice);
      await harness.addPerson(second, bob);
    });

    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it('finds the owner of each person', async () => {
      expect(await repository.findOwner(first)).toBe(alice);
      expect(await repository.findOwner(second)).toBe(bob);
    });

    it('returns undefined for the owner of an unknown person', async () => {
      expect(await repository.findOwner(asPersonId('missing'))).toBeUndefined();
    });

    it.each(['view', 'manage'] as const)('finds a %s grant', async (right) => {
      await harness?.grant(first, bob, right);
      expect(await repository.findGrant(first, bob)).toEqual({ right, permissions: [] });
    });

    it('finds what an account was given besides its right, and nothing of others', async () => {
      await harness?.grant(first, bob, 'view');
      await harness?.grant(first, carol, 'manage');
      await harness?.grant(second, carol, 'view');
      await harness?.permit(first, bob, 'take-back-consent');
      await harness?.permit(second, carol, 'one from a later version');
      await harness?.permit(second, carol, 'take-back-consent');
      expect(await repository.findGrant(first, bob)).toEqual({
        right: 'view',
        permissions: ['take-back-consent'],
      });
      expect(await repository.findGrant(first, carol)).toEqual({
        right: 'manage',
        permissions: [],
      });
      const both = await repository.findGrant(second, carol);
      expect(both?.right).toBe('view');
      expect([...(both?.permissions ?? [])].sort()).toEqual([
        'one from a later version',
        'take-back-consent',
      ]);
    });

    it('returns undefined when there is no grant', async () => {
      expect(await repository.findGrant(first, bob)).toBeUndefined();
      expect(await repository.findGrant(asPersonId('missing'), bob)).toBeUndefined();
    });

    it('does not report ownership as a grant', async () => {
      expect(await repository.findGrant(first, alice)).toBeUndefined();
    });

    it('keeps a grant to the one person and the one account it names', async () => {
      await harness?.grant(first, carol, 'manage');
      expect(await repository.findGrant(second, carol)).toBeUndefined();
      expect(await repository.findGrant(first, bob)).toBeUndefined();
    });

    it('keeps different rights for different accounts on one person', async () => {
      await harness?.grant(first, bob, 'view');
      await harness?.grant(first, carol, 'manage');
      expect(await repository.findGrant(first, bob)).toMatchObject({ right: 'view' });
      expect(await repository.findGrant(first, carol)).toMatchObject({ right: 'manage' });
    });

    it('says of each account whether it is active, and nothing of others', async () => {
      await harness?.setStatus(alice, 'disabled');
      await harness?.setStatus(carol, 'one from a later version');
      expect(await Promise.all([alice, bob, carol].map((id) => repository.isActive(id)))).toEqual([
        false,
        true,
        false,
      ]);
      await harness?.setStatus(alice, 'active');
      expect(await repository.isActive(alice)).toBe(true);
    });

    it('says the same of an account that is gone as of one that is disabled', async () => {
      await harness?.removeAccount(carol);
      expect(await repository.isActive(carol)).toBe(false);
    });

    it('treats ids as plain values, not as query text', async () => {
      const hostile = "' OR '1'='1";
      expect(await repository.findOwner(asPersonId(hostile))).toBeUndefined();
      expect(await repository.findGrant(first, asAccountId(hostile))).toBeUndefined();
    });
  });
}
