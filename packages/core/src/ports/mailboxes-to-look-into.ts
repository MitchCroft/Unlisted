import type { PersonId } from '../ids.js';
import type { MailboxLogin } from './upstream.js';

export interface MailboxToLookInto {
  /** Another one for another account, server or choice of folders, and not for another password. */
  readonly fingerprint: string;
  readonly login: MailboxLogin;
}

/** Where the job that looks for replies gets the mailbox from. It looks for none itself. */
export interface MailboxesToLookInto {
  /**
   * The mailbox of a person with its password. Undefined when there is none that counts as connected
   * (`connectedSettings`). Settings, password and test are from one moment, so a password never goes to
   * another server than the one that it was typed in for, and none is tried that was refused.
   */
  open(personId: PersonId): Promise<MailboxToLookInto | undefined>;
}
