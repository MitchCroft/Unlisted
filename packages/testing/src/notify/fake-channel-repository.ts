import type {
  AccountId,
  Channel,
  ChannelChoice,
  ChannelList,
  ChannelRepository,
  DeliveryFailure,
} from '@unlisted/core';

/**
 * In-memory channels for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/notifications`), but does not check that the account exists.
 */
export class FakeChannelRepository implements ChannelRepository {
  private readonly channels = new Map<string, Channel>();
  private readonly damaged = new Map<string, AccountId>();

  /** The account has a channel with this id that cannot be read. */
  damage(id: string, accountId: AccountId): this {
    this.damaged.set(id, accountId);
    return this;
  }

  list(accountId: AccountId): Promise<ChannelList> {
    const its = [...this.channels.values()]
      .filter((channel) => channel.accountId === accountId && !this.damaged.has(channel.id))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    const damaged = [...this.damaged.values()]
      .filter((owner) => owner === accountId)
      .map(() => 'notification_channel.settings');
    return Promise.resolve({ channels: structuredClone(its), damaged });
  }

  add(channel: Omit<Channel, 'failure'>): Promise<void> {
    if (this.channels.has(channel.id)) return Promise.reject(new Error('This id is taken'));
    this.channels.set(channel.id, structuredClone({ ...channel, failure: undefined }));
    return Promise.resolve();
  }

  /** For `FakeCredentialRepository`, which changes the same row in a real database. */
  enter(accountId: AccountId, id: string, settings: Channel['settings']): boolean {
    const channel = this.own(accountId, id);
    if (channel === undefined) return false;
    this.channels.set(id, structuredClone({ ...channel, settings, failure: undefined }));
    return true;
  }

  has(accountId: AccountId, id: string): boolean {
    return this.own(accountId, id) !== undefined;
  }

  choose(accountId: AccountId, id: string, choice: Partial<ChannelChoice>): Promise<boolean> {
    const channel = this.own(accountId, id);
    if (channel === undefined) return Promise.resolve(false);
    this.channels.set(id, structuredClone({ ...channel, ...choice }));
    return Promise.resolve(true);
  }

  remove(accountId: AccountId, id: string): Promise<void> {
    if (this.own(accountId, id) !== undefined) this.channels.delete(id);
    return Promise.resolve();
  }

  saveOutcome(
    accountId: AccountId,
    id: string,
    failure: DeliveryFailure | undefined,
  ): Promise<void> {
    const channel = this.own(accountId, id);
    if (channel !== undefined) this.channels.set(id, structuredClone({ ...channel, failure }));
    return Promise.resolve();
  }

  private own(accountId: AccountId, id: string): Channel | undefined {
    const channel = this.channels.get(id);
    return channel?.accountId === accountId ? channel : undefined;
  }
}
