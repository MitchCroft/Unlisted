import type { AccountId, PersonId } from '../ids.js';

/** The last time the app tried to log in to a mailbox, and how that went. */
export interface MailTest {
  readonly at: Date;
  readonly result: string;
}

/** What is stored about a mailbox, apart from its secret. */
export interface MailConnectionDetails {
  readonly id: string;
  readonly personId: PersonId;
  readonly kind: string;
  readonly preset: string | undefined;
  /** Never a password or token: these are stored and returned in plaintext. */
  readonly settings: Readonly<Record<string, unknown>>;
  /** Undefined until the settings that are stored now have been tested. */
  readonly lastTest: MailTest | undefined;
}

/** A mailbox as it is stored. Only for `CredentialStore` and `CredentialReader`. */
export interface StoredMailConnection extends MailConnectionDetails {
  /** Output of `SecretBox.seal`, never plaintext. Undefined when the mailbox has no secret. */
  readonly sealedSecret: string | undefined;
}

/**
 * Sealed credentials and the mailboxes they belong to. Every method names the owner, and a record of
 * another owner is treated as one that does not exist. Implementations never see plaintext, and their
 * errors never repeat a stored value.
 */
export interface CredentialRepository {
  /** In the order of their ids. */
  listMailConnections(personId: PersonId): Promise<readonly StoredMailConnection[]>;
  findMailConnection(
    personId: PersonId,
    connectionId: string,
  ): Promise<StoredMailConnection | undefined>;
  /** Adds a mailbox, or replaces everything about it. Fails when the id belongs to another person. */
  saveMailConnection(connection: StoredMailConnection): Promise<void>;
  /** Leaves everything else as it is. Does nothing when the mailbox is gone. */
  recordMailTest(personId: PersonId, connectionId: string, test: MailTest): Promise<void>;
  removeMailConnection(personId: PersonId, connectionId: string): Promise<void>;

  /** Undefined when the account has no such channel. */
  findChannelSecret(
    accountId: AccountId,
    channelId: string,
  ): Promise<{ readonly sealedSecret: string | undefined } | undefined>;
  /** Replaces the secret of an existing channel. Fails when the account has no such channel. */
  saveChannelSecret(
    accountId: AccountId,
    channelId: string,
    sealedSecret: string | undefined,
  ): Promise<void>;
}
