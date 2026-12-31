import type { CredentialReader } from '../credentials/credential-reader.js';
import type { PersonId } from '../ids.js';
import { connectedSettings } from '../mailbox/connected-mailbox.js';
import type { CredentialRepository } from '../ports/credential-repository.js';
import type { MailboxesToSendFrom, OpenedMailbox } from '../ports/mailboxes-to-send-from.js';
import type { TextHash } from '../ports/text-hash.js';
import { connectionFingerprint, mailboxFingerprint } from './fingerprints.js';

/** The mailboxes that people have connected. Only for the job that sends. */
export class StoredMailboxes implements MailboxesToSendFrom {
  constructor(
    private readonly repository: Pick<CredentialRepository, 'listMailConnections'>,
    private readonly reader: Pick<CredentialReader, 'openMailConnection'>,
    private readonly hash: TextHash,
  ) {}

  async open(personId: PersonId, fingerprint: string): Promise<OpenedMailbox | undefined> {
    const stored = await this.repository.listMailConnections(personId);
    const its = stored.find((each) => connectionFingerprint(each, this.hash) === fingerprint);
    if (its === undefined) return undefined;
    // It can have been saved again since, so what counts is what is read together with the password: the
    // settings, and whether both have passed their test.
    const opened = await this.reader.openMailConnection(personId, its.id);
    if (opened?.credential.state !== 'stored') return undefined;
    const { credential, id } = opened;
    const settings = connectedSettings({ ...opened, secretState: credential.state });
    if (settings === undefined) return undefined;
    return {
      fingerprint: mailboxFingerprint(id, settings, this.hash),
      login: { settings, password: credential.secret },
    };
  }
}
