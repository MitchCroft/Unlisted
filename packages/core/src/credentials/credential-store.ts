import type { AccountId, PersonId } from '../ids.js';
import type {
  CredentialRepository,
  MailConnectionDetails,
  MailTest,
  StoredMailConnection,
} from '../ports/credential-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { SecretBox } from '../ports/secret-box.js';
import { openSecret, type SecretState } from './open-secret.js';
import type { Secret } from './secret.js';

/** A mailbox as the app shows it: whether a secret is stored and works, never the secret. */
export interface MailConnection extends MailConnectionDetails {
  readonly secretState: SecretState;
}

export interface NewMailConnection {
  /** The mailbox to replace. Undefined adds one. */
  readonly id: string | undefined;
  readonly personId: PersonId;
  readonly kind: string;
  readonly preset: string | undefined;
  /** Never a password or token: these are stored and returned in plaintext. */
  readonly settings: Readonly<Record<string, unknown>>;
  readonly secret: Secret | undefined;
}

/**
 * Stores credentials sealed, and reads everything about them but the secret. This is the side for
 * requests; only a job gets a secret back, from `CredentialReader`. It does not check who may use a
 * person or an account: the caller does that first.
 */
export class CredentialStore {
  constructor(
    private readonly repository: CredentialRepository,
    private readonly box: SecretBox,
    private readonly ids: IdGenerator,
  ) {}

  async listMailConnections(personId: PersonId): Promise<readonly MailConnection[]> {
    const stored = await this.repository.listMailConnections(personId);
    return stored.map((connection) => describeMailConnection(this.box, connection));
  }

  async findMailConnection(
    personId: PersonId,
    connectionId: string,
  ): Promise<MailConnection | undefined> {
    const stored = await this.repository.findMailConnection(personId, connectionId);
    return stored === undefined ? undefined : describeMailConnection(this.box, stored);
  }

  /**
   * Adds or replaces a mailbox. Settings and secret always change together: if the server could be
   * changed on its own, a person with access to the mailbox's settings but not its password could
   * point it at a server of theirs and be sent the password.
   */
  async saveMailConnection(connection: NewMailConnection): Promise<MailConnection> {
    const { personId, kind, preset, settings, secret } = connection;
    const id = connection.id ?? this.ids.newId();
    const stored: StoredMailConnection = {
      id,
      personId,
      kind,
      preset,
      settings,
      lastTest: undefined,
      sealedSecret:
        secret &&
        this.box.seal(secret.reveal(), { kind: 'mail-connection', personId, connectionId: id }),
    };
    await this.repository.saveMailConnection(stored);
    return describeMailConnection(this.box, stored);
  }

  recordMailTest(personId: PersonId, connectionId: string, test: MailTest): Promise<void> {
    return this.repository.recordMailTest(personId, connectionId, test);
  }

  removeMailConnection(personId: PersonId, connectionId: string): Promise<void> {
    return this.repository.removeMailConnection(personId, connectionId);
  }

  /** Undefined when the account has no such channel. */
  async channelSecretState(
    accountId: AccountId,
    channelId: string,
  ): Promise<SecretState | undefined> {
    const stored = await this.repository.findChannelSecret(accountId, channelId);
    if (stored === undefined) return undefined;
    const context = { kind: 'notification-channel', accountId, channelId } as const;
    return openSecret(this.box, stored.sealedSecret, context).state;
  }

  /** Replaces the secret of an existing channel, or takes it away. */
  async saveChannelSecret(
    accountId: AccountId,
    channelId: string,
    secret: Secret | undefined,
  ): Promise<void> {
    const context = { kind: 'notification-channel', accountId, channelId } as const;
    const sealed = secret && this.box.seal(secret.reveal(), context);
    await this.repository.saveChannelSecret(accountId, channelId, sealed);
  }
}

/** Lists each field, so that nothing added to the stored record is ever shown by accident. */
function describeMailConnection(box: SecretBox, stored: StoredMailConnection): MailConnection {
  const { id, personId, kind, preset, settings, lastTest, sealedSecret } = stored;
  const context = { kind: 'mail-connection', personId, connectionId: id } as const;
  const secretState = openSecret(box, sealedSecret, context).state;
  return { id, personId, kind, preset, settings, lastTest, secretState };
}
