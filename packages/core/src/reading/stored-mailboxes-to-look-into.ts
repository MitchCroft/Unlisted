import type { CredentialReader } from '../credentials/credential-reader.js';
import type { PersonId } from '../ids.js';
import { connectedSettings } from '../mailbox/connected-mailbox.js';
import type { CredentialRepository } from '../ports/credential-repository.js';
import type { MailboxesToLookInto, MailboxToLookInto } from '../ports/mailboxes-to-look-into.js';
import type { TextHash } from '../ports/text-hash.js';
import { stableText } from '../requests/stored-text.js';

/** The mailboxes that people have connected. Only for the job that looks for replies. */
export class StoredMailboxesToLookInto implements MailboxesToLookInto {
  constructor(
    private readonly repository: Pick<CredentialRepository, 'listMailConnections'>,
    private readonly reader: Pick<CredentialReader, 'openMailConnection'>,
    private readonly hash: TextHash,
  ) {}

  async open(personId: PersonId): Promise<MailboxToLookInto | undefined> {
    // The first one is the mailbox of the person, as for the pages.
    const [its] = await this.repository.listMailConnections(personId);
    if (its === undefined) return undefined;
    // It can have been saved again since, so what counts is what is read together with the password.
    const opened = await this.reader.openMailConnection(personId, its.id);
    if (opened?.credential.state !== 'stored') return undefined;
    const { credential, id } = opened;
    const settings = connectedSettings({ ...opened, secretState: credential.state });
    if (settings === undefined) return undefined;
    const { mailboxes, reading, username } = settings;
    return {
      fingerprint: this.hash.sha256(stableText({ id, username, reading, mailboxes })),
      login: { settings, password: credential.secret },
    };
  }
}
