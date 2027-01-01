import { asAccountId, asPersonId } from '@unlisted/core';
import type {
  AccountId,
  CredentialRepository,
  PersonId,
  StoredMailConnection,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation: the repository, and the channels behind it. */
export interface CredentialRepositoryHarness {
  readonly repository: CredentialRepository;
  addChannel(accountId: AccountId, channelId: string): Promise<void>;
  close(): Promise<void>;
}

const alice = asAccountId('account-alice');
const bob = asAccountId('account-bob');
const first = asPersonId('person-1');
const second = asPersonId('person-2');

/** What the suite uses. A harness with real foreign keys creates these first. */
export const CONTRACT_ACCOUNTS: readonly AccountId[] = [alice, bob];
export const CONTRACT_PEOPLE: readonly [PersonId, AccountId][] = [
  [first, alice],
  [second, bob],
];

const mailbox: StoredMailConnection = {
  id: 'mailbox-1',
  personId: first,
  kind: 'smtp',
  preset: 'example',
  settings: { user: 'one@example.org', mailboxes: ['INBOX', 'Junk'], port: 465 },
  lastTest: undefined,
  sealedSecret: 'sealed-1',
};
const tested = { at: new Date('2026-12-29T01:02:03.456Z'), result: 'passed' };

/** The behaviour every `CredentialRepository` must have, whether a fake or a real database. */
export function describeCredentialRepositoryContract(
  implementation: string,
  createHarness: () => Promise<CredentialRepositoryHarness>,
): void {
  describe(`[isolation-rule-6] CredentialRepository contract: ${implementation}`, () => {
    let harness: CredentialRepositoryHarness | undefined;
    let repository: CredentialRepository;

    beforeEach(async () => {
      harness = await createHarness();
      repository = harness.repository;
      await harness.addChannel(alice, 'channel-1');
      await harness.addChannel(bob, 'channel-2');
    });

    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it('returns a mailbox as it was saved', async () => {
      await repository.addMailConnection(mailbox);
      expect(await repository.findMailConnection(first, 'mailbox-1')).toEqual(mailbox);
    });

    it('returns a mailbox without a preset or a secret, and with a test', async () => {
      const bare = { ...mailbox, preset: undefined, sealedSecret: undefined, lastTest: tested };
      await repository.addMailConnection(bare);
      expect(await repository.findMailConnection(first, 'mailbox-1')).toEqual(bare);
    });

    it('replaces everything about a mailbox, and nothing about another', async () => {
      const other = { ...mailbox, id: 'mailbox-2', sealedSecret: 'sealed-2' };
      await repository.addMailConnection({ ...mailbox, lastTest: tested });
      await repository.addMailConnection(other);
      const replacement: StoredMailConnection = {
        id: 'mailbox-1',
        personId: first,
        kind: 'other',
        preset: undefined,
        settings: {},
        lastTest: undefined,
        sealedSecret: undefined,
      };
      expect(await repository.replaceMailConnection(replacement)).toBe(true);
      expect(await repository.listMailConnections(first)).toEqual([replacement, other]);
    });

    it('does not find a mailbox through another person', async () => {
      await repository.addMailConnection(mailbox);
      expect(await repository.listMailConnections(second)).toEqual([]);
      expect(await repository.findMailConnection(second, 'mailbox-1')).toBeUndefined();
      expect(await repository.findMailConnection(first, 'missing')).toBeUndefined();
    });

    it('does not change or remove a mailbox through another person', async () => {
      await repository.addMailConnection(mailbox);
      const taken = { ...mailbox, personId: second, sealedSecret: 'taken' };
      await expect(repository.addMailConnection(taken)).rejects.toThrow();
      expect(await repository.replaceMailConnection(taken)).toBe(false);
      expect(await repository.recordMailTest(second, 'mailbox-1', 'sealed-1', tested)).toBe(false);
      await repository.removeMailSecret(second, 'mailbox-1');
      await repository.removeMailConnection(second, 'mailbox-1');
      expect(await repository.findMailConnection(first, 'mailbox-1')).toEqual(mailbox);
      expect(await repository.listMailConnections(second)).toEqual([]);
    });

    it('records a test without touching the rest', async () => {
      await repository.addMailConnection(mailbox);
      expect(await repository.recordMailTest(first, 'mailbox-1', 'sealed-1', tested)).toBe(true);
      expect(await repository.findMailConnection(first, 'mailbox-1')).toEqual({
        ...mailbox,
        lastTest: tested,
      });
    });

    it('does not record a test on what was saved after it began', async () => {
      const newer = { ...mailbox, settings: { user: 'two@example.org' }, sealedSecret: 'sealed-2' };
      await repository.addMailConnection(mailbox);
      await repository.replaceMailConnection(newer);
      expect(await repository.recordMailTest(first, 'mailbox-1', 'sealed-1', tested)).toBe(false);
      await repository.addMailConnection({ ...newer, id: 'mailbox-2', sealedSecret: undefined });
      expect(await repository.recordMailTest(first, 'mailbox-2', 'sealed-1', tested)).toBe(false);
      expect((await repository.listMailConnections(first)).map((one) => one.lastTest)).toEqual([
        undefined,
        undefined,
      ]);
    });

    it('takes away the secret and its test, and nothing else', async () => {
      await repository.addMailConnection({ ...mailbox, lastTest: tested });
      await repository.addMailConnection({ ...mailbox, id: 'mailbox-2' });
      await repository.removeMailSecret(first, 'mailbox-1');
      expect(await repository.listMailConnections(first)).toEqual([
        { ...mailbox, sealedSecret: undefined },
        { ...mailbox, id: 'mailbox-2' },
      ]);
    });

    it('does not replace a mailbox by adding one', async () => {
      await repository.addMailConnection(mailbox);
      await expect(
        repository.addMailConnection({ ...mailbox, sealedSecret: 'sealed-2' }),
      ).rejects.toThrow();
      expect(await repository.listMailConnections(first)).toEqual([mailbox]);
    });

    it('does not bring a removed mailbox back', async () => {
      await repository.addMailConnection(mailbox);
      await repository.removeMailConnection(first, 'mailbox-1');
      expect(await repository.replaceMailConnection(mailbox)).toBe(false);
      expect(await repository.recordMailTest(first, 'mailbox-1', 'sealed-1', tested)).toBe(false);
      await repository.removeMailSecret(first, 'mailbox-1');
      expect(await repository.listMailConnections(first)).toEqual([]);
    });

    it('adds the only mailbox of a person, and no second one, also when two come at once', async () => {
      const other = { ...mailbox, id: 'mailbox-2', sealedSecret: 'sealed-2' };
      const added = await Promise.all([
        repository.addOnlyMailConnection(mailbox),
        repository.addOnlyMailConnection(other),
      ]);
      expect([...added].sort()).toEqual([false, true]);
      expect(await repository.listMailConnections(first)).toEqual([added[0] ? mailbox : other]);
      // That is about each person by themselves.
      const ofSecond = { ...mailbox, id: 'mailbox-3', personId: second };
      expect(await repository.addOnlyMailConnection(ofSecond)).toBe(true);
      expect(await repository.listMailConnections(second)).toEqual([ofSecond]);
      expect(await repository.addOnlyMailConnection({ ...ofSecond, id: 'mailbox-4' })).toBe(false);
    });

    it('replaces a mailbox only while it holds the sealed value that was read', async () => {
      const changed = {
        ...mailbox,
        settings: { user: 'two@example.org' },
        sealedSecret: 'sealed-2',
      };
      await repository.addMailConnection(mailbox);
      expect(await repository.replaceMailConnection(changed, { sealedSecret: 'sealed-0' })).toBe(
        false,
      );
      expect(await repository.replaceMailConnection(changed, { sealedSecret: undefined })).toBe(
        false,
      );
      expect(await repository.listMailConnections(first)).toEqual([mailbox]);
      expect(await repository.replaceMailConnection(changed, { sealedSecret: 'sealed-1' })).toBe(
        true,
      );
      expect(await repository.listMailConnections(first)).toEqual([changed]);
      await repository.removeMailSecret(first, 'mailbox-1');
      expect(await repository.replaceMailConnection(changed, { sealedSecret: 'sealed-2' })).toBe(
        false,
      );
      expect(await repository.replaceMailConnection(changed, { sealedSecret: undefined })).toBe(
        true,
      );
      const ofSecond = { ...changed, personId: second };
      expect(await repository.replaceMailConnection(ofSecond, { sealedSecret: 'sealed-2' })).toBe(
        false,
      );
    });

    it('lists mailboxes in the order of their ids', async () => {
      for (const id of ['mailbox-2', 'mailbox-3', 'mailbox-1']) {
        await repository.addMailConnection({ ...mailbox, id });
      }
      const ids = (await repository.listMailConnections(first)).map(({ id }) => id);
      expect(ids).toEqual(['mailbox-1', 'mailbox-2', 'mailbox-3']);
    });

    it('saves, replaces and takes away the secret of a channel', async () => {
      expect(await repository.findChannelSecret(alice, 'channel-1')).toEqual({});
      for (const sealedSecret of ['sealed-1', 'sealed-2', undefined]) {
        await repository.saveChannelSecret(alice, 'channel-1', sealedSecret);
        expect(await repository.findChannelSecret(alice, 'channel-1')).toEqual({ sealedSecret });
      }
    });

    it('replaces the secret of a channel together with its settings', async () => {
      await repository.saveChannelSecret(alice, 'channel-1', 'sealed-1');
      const settings = { server: 'https://two.example.org' };
      for (const sealedSecret of ['sealed-2', undefined]) {
        const changed = { settings, sealedSecret };
        expect(await repository.replaceChannel(bob, 'channel-1', changed)).toBe(false);
        expect(await repository.replaceChannel(alice, 'missing', changed)).toBe(false);
        expect(await repository.replaceChannel(alice, 'channel-1', changed)).toBe(true);
        expect(await repository.findChannelSecret(alice, 'channel-1')).toEqual({ sealedSecret });
        expect(await repository.findChannelSecret(bob, 'channel-2')).toEqual({});
      }
    });

    it('keeps the secret of a channel to its account', async () => {
      await repository.saveChannelSecret(alice, 'channel-1', 'sealed-1');
      expect(await repository.findChannelSecret(bob, 'channel-1')).toBeUndefined();
      for (const [account, channel] of [
        [bob, 'channel-1'],
        [alice, 'missing'],
      ] as const) {
        await expect(repository.saveChannelSecret(account, channel, 'taken')).rejects.toThrow(
          'This account has no such notification channel',
        );
      }
      expect(await repository.findChannelSecret(alice, 'channel-1')).toEqual({
        sealedSecret: 'sealed-1',
      });
      expect(await repository.findChannelSecret(bob, 'channel-2')).toEqual({});
    });
  });
}
