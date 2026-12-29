import type { AccountId, PersonId } from '../ids.js';
import type {
  CredentialRepository,
  MailConnectionDetails,
} from '../ports/credential-repository.js';
import type { SecretBox } from '../ports/secret-box.js';
import { openSecret, type OpenedSecret } from './open-secret.js';
import { Secret } from './secret.js';

export interface OpenedMailConnection extends MailConnectionDetails {
  readonly credential: OpenedSecret;
  /**
   * What `CredentialStore.recordMailTest` needs to tell whether the mailbox was saved again since.
   * Undefined when no secret is stored. It is the sealed value, so it is kept out of logs too.
   */
  readonly version: Secret | undefined;
}

/**
 * The only way to get a stored secret back, for the worker just before a job or a notification.
 * Never give it to code that answers requests: that uses `CredentialStore`.
 */
export class CredentialReader {
  constructor(
    private readonly repository: CredentialRepository,
    private readonly box: SecretBox,
  ) {}

  /** The settings and the secret as stored at one moment. Undefined when there is no such mailbox. */
  async openMailConnection(
    personId: PersonId,
    connectionId: string,
  ): Promise<OpenedMailConnection | undefined> {
    const stored = await this.repository.findMailConnection(personId, connectionId);
    if (stored === undefined) return undefined;
    const { kind, preset, settings, lastTest, sealedSecret } = stored;
    const context = { kind: 'mail-connection', personId, connectionId } as const;
    const credential = openSecret(this.box, sealedSecret, context);
    const version = sealedSecret === undefined ? undefined : new Secret(sealedSecret);
    return { id: connectionId, personId, kind, preset, settings, lastTest, credential, version };
  }

  /** Undefined when the account has no such channel. */
  async openChannelSecret(
    accountId: AccountId,
    channelId: string,
  ): Promise<OpenedSecret | undefined> {
    const stored = await this.repository.findChannelSecret(accountId, channelId);
    if (stored === undefined) return undefined;
    const context = { kind: 'notification-channel', accountId, channelId } as const;
    return openSecret(this.box, stored.sealedSecret, context);
  }
}
