import type { AccountId, PersonId } from '../ids.js';
import type {
  CredentialRepository,
  MailConnectionDetails,
} from '../ports/credential-repository.js';
import type { Logger } from '../ports/logger.js';
import type { SecretBox, SecretContext } from '../ports/secret-box.js';
import type { ProblemCode } from '../problems/problems.js';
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

const DOES_NOT_OPEN: ProblemCode = 'KEY-01';

/**
 * The only way to get a stored secret back, for the worker just before a job or a notification.
 * Never give it to code that answers requests: that uses `CredentialStore`.
 *
 * It logs a stored secret that does not open, once for each, until that one opens again or is found to
 * be taken away. It remembers them itself, so the app makes one reader and keeps it, not one for each
 * job.
 */
export class CredentialReader {
  private readonly logged = new Set<string>();

  constructor(
    private readonly repository: CredentialRepository,
    private readonly box: SecretBox,
    private readonly logger: Logger,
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
    const credential = this.open(sealedSecret, context, 'mailbox', connectionId);
    // An empty one is damaged. It does not open, so nobody can test it.
    const version = sealedSecret ? new Secret(sealedSecret) : undefined;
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
    return this.open(stored.sealedSecret, context, 'notification channel', channelId);
  }

  private open(
    sealed: string | undefined,
    context: SecretContext,
    belongsTo: 'mailbox' | 'notification channel',
    id: string,
  ): OpenedSecret {
    const opened = openSecret(this.box, sealed, context);
    const secret = `${belongsTo} ${id}`;
    if (opened.state !== 'reconnect') {
      this.logged.delete(secret);
    } else if (!this.logged.has(secret)) {
      this.logged.add(secret);
      // Nothing about the value, and nothing of the error: a changed key and a damaged value look the
      // same, so there is no more to say.
      this.logger.warn(
        'A stored password or token does not open with this SECRET_KEY. If the key was changed by ' +
          'mistake, put the old one back, and it works again. If only this one does not open, the ' +
          'stored value is damaged and has to be entered again',
        { problemCode: DOES_NOT_OPEN, belongsTo, id },
      );
    }
    return opened;
  }
}
