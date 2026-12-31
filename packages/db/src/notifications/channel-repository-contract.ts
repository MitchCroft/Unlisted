import {
  asAccountId,
  type AccountId,
  type Channel,
  type ChannelRepository,
  type EventKind,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface ChannelRepositoryHarness {
  readonly repository: ChannelRepository;
  close(): Promise<void>;
}

const [alma, bert] = ['account-alma', 'account-bert'].map(asAccountId) as [AccountId, AccountId];
/** What the suite uses. A harness with real foreign keys creates these first. */
export const CHANNEL_ACCOUNTS = [alma, bert];

const channel = (id: string, more: Partial<Channel> = {}): Omit<Channel, 'failure'> => ({
  id,
  accountId: alma,
  kind: 'ntfy',
  settings: { server: 'https://ntfy.example.org', nested: { number: 1 } },
  isEnabled: true,
  kinds: ['action_needed', 'credentials_failed'],
  ...more,
});
const FAILED = { at: new Date('2026-12-31T08:13:00.456Z'), problem: 'sign-in-refused' } as const;

/** The behaviour that every `ChannelRepository` must have, whether a fake or a real database. */
export function describeChannelRepositoryContract(
  implementation: string,
  create: () => Promise<ChannelRepositoryHarness>,
): void {
  describe(`[contract-tests] ChannelRepository: ${implementation}`, () => {
    let harness: ChannelRepositoryHarness;
    let repository: ChannelRepository;
    beforeEach(async () => {
      harness = await create();
      ({ repository } = harness);
    });
    afterEach(() => harness.close());

    const listOf = async (accountId = alma) => (await repository.list(accountId)).channels;

    it('[notify-routing] gives the channels of an account back as they were saved', async () => {
      const [one, two] = [channel('one'), channel('two', { isEnabled: false, kinds: [] })];
      await repository.add(two);
      await repository.add(one);
      await repository.add(channel('three', { accountId: bert }));
      const none = { failure: undefined };
      expect(await repository.list(alma)).toEqual({
        channels: [
          { ...one, ...none },
          { ...two, ...none },
        ],
        damaged: [],
      });
      await expect(repository.add(channel('one', { accountId: bert }))).rejects.toThrow();
      expect(await listOf(bert)).toHaveLength(1);
    });

    it('[notify-routing] changes what the person chose, and leaves the rest', async () => {
      await repository.add(channel('one'));
      await repository.add(channel('two'));
      const kinds: EventKind[] = ['reply_received'];
      expect(await repository.choose(alma, 'one', { kinds })).toBe(true);
      expect(await listOf()).toMatchObject([{ isEnabled: true, kinds }, channel('two')]);
      expect(await repository.choose(alma, 'one', { isEnabled: false })).toBe(true);
      expect(await repository.choose(alma, 'one', {})).toBe(true);
      expect(await listOf()).toMatchObject([
        { ...channel('one'), isEnabled: false, kinds },
        channel('two'),
      ]);
    });

    it('[notify-failure] keeps how the last message went', async () => {
      await repository.add(channel('one'));
      await repository.saveOutcome(alma, 'one', FAILED);
      expect(await listOf()).toMatchObject([{ ...channel('one'), failure: FAILED }]);
      await repository.saveOutcome(alma, 'one', undefined);
      expect((await listOf())[0]?.failure).toBeUndefined();
    });

    it('[isolation-rule-2] changes nothing of another account', async () => {
      await repository.add(channel('one'));
      for (const [accountId, id] of [
        [bert, 'one'],
        [alma, 'never-was'],
        [alma, 'one\0'],
      ] as const) {
        expect(await repository.choose(accountId, id, { isEnabled: false })).toBe(false);
        expect(await repository.choose(accountId, id, {})).toBe(false);
        await repository.saveOutcome(accountId, id, FAILED);
        await repository.remove(accountId, id);
      }
      expect(await listOf()).toEqual([{ ...channel('one'), failure: undefined }]);
      await repository.remove(alma, 'one');
      expect(await listOf()).toEqual([]);
    });
  });
}
