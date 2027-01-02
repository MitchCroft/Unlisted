import type { AccountId, PersonId } from '../ids.js';
import type {
  CredentialRepository,
  MailConnectionDetails,
  MailTest,
  StoredMailConnection,
} from '../ports/credential-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { SecretBox } from '../ports/secret-box.js';
import type { OpenedMailConnection } from './credential-reader.js';
import { openSecret, type SecretState } from './open-secret.js';
import { MailConnectionNotFoundError, SecretRequiredError, type Secret } from './secret.js';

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
  /** Required when replacing a mailbox. */
  readonly secret: Secret | undefined;
}

export interface MailboxesToRead {
  /** Undefined for the inbox and what the mail server marks as junk. */
  readonly mailboxes: readonly string[] | undefined;
  readonly lastTest: MailTest | undefined;
}

/** Of saving the one mailbox. Each needs somebody who adds or removes it at the same moment. */
const MOST_TRIES = 5;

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
   *
   * Throws `SecretRequiredError` for a replacement without a secret, and
   * `MailConnectionNotFoundError` when the mailbox to replace is not there. Neither changes anything.
   */
  async saveMailConnection(connection: NewMailConnection): Promise<MailConnection> {
    // Not only undefined: whatever comes from a request can be null, whatever its type says.
    if (connection.id !== undefined && !connection.secret) throw new SecretRequiredError();
    const stored = this.sealed(connection.id ?? this.ids.newId(), connection);
    if (connection.id === undefined) {
      await this.repository.addMailConnection(stored);
    } else if (!(await this.repository.replaceMailConnection(stored))) {
      throw new MailConnectionNotFoundError();
    }
    return describeMailConnection(this.box, stored);
  }

  /**
   * Saves the one mailbox that a person has: adds it, or replaces the one that is there. Of two at the
   * same moment, the later one stays, with the settings and the password that came together.
   *
   * Throws `SecretRequiredError` without a secret, and then changes nothing.
   */
  async saveOnlyMailbox(
    connection: Omit<NewMailConnection, 'id'>,
  ): Promise<{ readonly mailbox: MailConnection; readonly isNew: boolean }> {
    if (!connection.secret) throw new SecretRequiredError();
    for (let tries = 0; tries < MOST_TRIES; tries += 1) {
      const [known] = await this.repository.listMailConnections(connection.personId);
      const stored = this.sealed(known?.id ?? this.ids.newId(), connection);
      const isNew = known === undefined;
      // False when somebody else added or removed it since.
      const isSaved = isNew
        ? await this.repository.addOnlyMailConnection(stored)
        : await this.repository.replaceMailConnection(stored);
      if (isSaved) return { mailbox: describeMailConnection(this.box, stored), isNew };
    }
    throw new MailConnectionNotFoundError();
  }

  /**
   * Changes which mailboxes are read, and nothing else: there is no way to give a server or a name to log
   * in with, so no password is needed. It seals the stored password anew, so that a test which began before
   * is not recorded any more. `lastTest` is what counts as the last test from now on.
   *
   * False, with nothing changed, when the mailbox was saved again or removed at this moment.
   */
  async changeMailboxesToRead(
    { personId, id }: Pick<MailConnection, 'personId' | 'id'>,
    { mailboxes, lastTest }: MailboxesToRead,
  ): Promise<boolean> {
    const stored = await this.repository.findMailConnection(personId, id);
    if (stored === undefined) return false;
    const { mailboxes: _before, ...settings } = stored.settings;
    const { sealedSecret } = stored;
    const context = { kind: 'mail-connection', personId, connectionId: id } as const;
    const opened = openSecret(this.box, sealedSecret, context);
    const changed: StoredMailConnection = {
      ...stored,
      settings: { ...settings, ...(mailboxes === undefined ? {} : { mailboxes }) },
      lastTest,
      // One that does not open stays as it is: it can still open with the right key.
      sealedSecret:
        opened.state === 'stored' ? this.box.seal(opened.secret.reveal(), context) : sealedSecret,
    };
    return this.repository.replaceMailConnection(changed, { sealedSecret });
  }

  /**
   * Records how a login with an opened mailbox went. False, with nothing recorded, when the mailbox
   * was saved or removed since it was opened, or has no secret to log in with.
   */
  async recordMailTest(tested: OpenedMailConnection, test: MailTest): Promise<boolean> {
    const { personId, id, version } = tested;
    if (version === undefined) return false;
    return this.repository.recordMailTest(personId, id, version.reveal(), test);
  }

  /** The only way to take a password away and keep the mailbox. */
  removeMailSecret(personId: PersonId, connectionId: string): Promise<void> {
    return this.repository.removeMailSecret(personId, connectionId);
  }

  removeMailConnection(personId: PersonId, connectionId: string): Promise<void> {
    return this.repository.removeMailConnection(personId, connectionId);
  }

  private sealed(
    id: string,
    { personId, kind, preset, settings, secret }: Omit<NewMailConnection, 'id'>,
  ): StoredMailConnection {
    const context = { kind: 'mail-connection', personId, connectionId: id } as const;
    return {
      id,
      personId,
      kind,
      preset,
      settings,
      lastTest: undefined,
      sealedSecret: secret && this.box.seal(secret.reveal(), context),
    };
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

  /** Replaces the secret of an existing channel. */
  async saveChannelSecret(accountId: AccountId, channelId: string, secret: Secret): Promise<void> {
    const context = { kind: 'notification-channel', accountId, channelId } as const;
    const sealed = this.box.seal(secret.reveal(), context);
    await this.repository.saveChannelSecret(accountId, channelId, sealed);
  }

  /**
   * Replaces the settings and the secret of a channel. They always change together, as those of a mailbox do:
   * otherwise another address would be sent the secret from before. False when the account has no such channel.
   */
  changeChannel(
    accountId: AccountId,
    channelId: string,
    {
      settings,
      secret,
    }: {
      readonly settings: Readonly<Record<string, unknown>>;
      readonly secret: Secret | undefined;
    },
  ): Promise<boolean> {
    const context = { kind: 'notification-channel', accountId, channelId } as const;
    const sealedSecret = secret && this.box.seal(secret.reveal(), context);
    return this.repository.replaceChannel(accountId, channelId, { settings, sealedSecret });
  }

  removeChannelSecret(accountId: AccountId, channelId: string): Promise<void> {
    return this.repository.saveChannelSecret(accountId, channelId, undefined);
  }
}

/** Lists each field, so that nothing added to the stored record is ever shown by accident. */
function describeMailConnection(box: SecretBox, stored: StoredMailConnection): MailConnection {
  const { id, personId, kind, preset, settings, lastTest, sealedSecret } = stored;
  const context = { kind: 'mail-connection', personId, connectionId: id } as const;
  const secretState = openSecret(box, sealedSecret, context).state;
  return { id, personId, kind, preset, settings, lastTest, secretState };
}
