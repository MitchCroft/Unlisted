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

/** What somebody has entered for a channel outside the app. */
export interface StoredChannelDetails {
  /** Nothing secret: these are stored and returned in plaintext. */
  readonly settings: Readonly<Record<string, unknown>>;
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
  /** Fails when the id is taken. */
  addMailConnection(connection: StoredMailConnection): Promise<void>;
  /**
   * Adds the first mailbox of a person. False, with nothing added, when they have one, also when both
   * are added at the same moment. Fails when the id is taken.
   */
  addOnlyMailConnection(connection: StoredMailConnection): Promise<boolean>;
  /**
   * Replaces everything about a mailbox. False, with nothing changed, when it does not exist, or when
   * `whileItHas` is given and it holds another sealed value by now.
   */
  replaceMailConnection(
    connection: StoredMailConnection,
    whileItHas?: Pick<StoredMailConnection, 'sealedSecret'>,
  ): Promise<boolean>;
  /**
   * Records a test if the mailbox still holds the sealed value it was tested with. Every save seals
   * anew, so another value means that something was saved since. False when nothing was recorded.
   */
  recordMailTest(
    personId: PersonId,
    connectionId: string,
    testedSealedSecret: string,
    test: MailTest,
  ): Promise<boolean>;
  /** Takes away the secret and the last test. Leaves the settings. */
  removeMailSecret(personId: PersonId, connectionId: string): Promise<void>;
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
  /**
   * Replaces the settings and the secret of a channel together, and forgets how the last message went. Leaves
   * what the person chose. False, with nothing changed, when the account has no such channel.
   */
  replaceChannel(
    accountId: AccountId,
    channelId: string,
    channel: StoredChannelDetails,
  ): Promise<boolean>;
}
