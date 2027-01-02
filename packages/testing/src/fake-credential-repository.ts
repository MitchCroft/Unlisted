import type {
  AccountId,
  CredentialRepository,
  MailTest,
  PersonId,
  StoredChannelDetails,
  StoredMailConnection,
} from '@unlisted/core';
import type { FakeChannelRepository } from './notify/fake-channel-repository.js';

interface FakeChannel {
  readonly accountId: AccountId;
  readonly sealedSecret: string | undefined;
}

/**
 * In-memory credentials for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/credentials`), but does not check that the person or account exists.
 */
export class FakeCredentialRepository implements CredentialRepository {
  private readonly connections = new Map<string, StoredMailConnection>();
  private readonly channels = new Map<string, FakeChannel>();

  /** With `stored`, the channels are those of that repository. Otherwise `addChannel` adds them. */
  constructor(private readonly stored?: FakeChannelRepository) {}

  addChannel(accountId: AccountId, channelId: string): this {
    this.channels.set(channelId, { accountId, sealedSecret: undefined });
    return this;
  }

  listMailConnections(personId: PersonId): Promise<readonly StoredMailConnection[]> {
    const found = [...this.connections.values()]
      .filter((connection) => connection.personId === personId)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return Promise.resolve(structuredClone(found));
  }

  findMailConnection(
    personId: PersonId,
    connectionId: string,
  ): Promise<StoredMailConnection | undefined> {
    return Promise.resolve(structuredClone(this.ownConnection(personId, connectionId)));
  }

  addMailConnection(connection: StoredMailConnection): Promise<void> {
    if (this.connections.has(connection.id)) {
      return Promise.reject(new Error('This id is already taken'));
    }
    this.connections.set(connection.id, structuredClone(connection));
    return Promise.resolve();
  }

  async addOnlyMailConnection(connection: StoredMailConnection): Promise<boolean> {
    const has = [...this.connections.values()].some(
      ({ personId }) => personId === connection.personId,
    );
    if (!has) await this.addMailConnection(connection);
    return !has;
  }

  replaceMailConnection(
    connection: StoredMailConnection,
    whileItHas?: Pick<StoredMailConnection, 'sealedSecret'>,
  ): Promise<boolean> {
    const existing = this.ownConnection(connection.personId, connection.id);
    if (existing === undefined) return Promise.resolve(false);
    if (whileItHas !== undefined && existing.sealedSecret !== whileItHas.sealedSecret) {
      return Promise.resolve(false);
    }
    this.connections.set(connection.id, structuredClone(connection));
    return Promise.resolve(true);
  }

  recordMailTest(
    personId: PersonId,
    connectionId: string,
    testedSealedSecret: string,
    test: MailTest,
  ): Promise<boolean> {
    const existing = this.ownConnection(personId, connectionId);
    if (existing?.sealedSecret !== testedSealedSecret) return Promise.resolve(false);
    this.connections.set(connectionId, { ...existing, lastTest: structuredClone(test) });
    return Promise.resolve(true);
  }

  removeMailSecret(personId: PersonId, connectionId: string): Promise<void> {
    const existing = this.ownConnection(personId, connectionId);
    if (existing !== undefined) {
      const bare = { ...existing, sealedSecret: undefined, lastTest: undefined };
      this.connections.set(connectionId, bare);
    }
    return Promise.resolve();
  }

  removeMailConnection(personId: PersonId, connectionId: string): Promise<void> {
    if (this.ownConnection(personId, connectionId) !== undefined) {
      this.connections.delete(connectionId);
    }
    return Promise.resolve();
  }

  findChannelSecret(
    accountId: AccountId,
    channelId: string,
  ): Promise<{ readonly sealedSecret: string | undefined } | undefined> {
    const channel = this.channelOf(accountId, channelId);
    return Promise.resolve(channel && { sealedSecret: channel.sealedSecret });
  }

  saveChannelSecret(
    accountId: AccountId,
    channelId: string,
    sealedSecret: string | undefined,
  ): Promise<void> {
    if (this.channelOf(accountId, channelId) === undefined) {
      return Promise.reject(new Error('This account has no such notification channel'));
    }
    this.channels.set(channelId, { accountId, sealedSecret });
    return Promise.resolve();
  }

  replaceChannel(
    accountId: AccountId,
    channelId: string,
    { settings, sealedSecret }: StoredChannelDetails,
  ): Promise<boolean> {
    if (this.channelOf(accountId, channelId) === undefined) return Promise.resolve(false);
    this.stored?.enter(accountId, channelId, settings);
    this.channels.set(channelId, { accountId, sealedSecret });
    return Promise.resolve(true);
  }

  private channelOf(accountId: AccountId, channelId: string): FakeChannel | undefined {
    const channel = this.channels.get(channelId);
    if (this.stored?.has(accountId, channelId) === true) {
      return { accountId, sealedSecret: channel?.sealedSecret };
    }
    return this.stored === undefined && channel?.accountId === accountId ? channel : undefined;
  }

  private ownConnection(
    personId: PersonId,
    connectionId: string,
  ): StoredMailConnection | undefined {
    const connection = this.connections.get(connectionId);
    return connection?.personId === personId ? connection : undefined;
  }
}
