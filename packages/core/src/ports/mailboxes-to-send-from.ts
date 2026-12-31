import type { PersonId } from '../ids.js';
import type { MailboxLogin } from './upstream.js';

/** A mailbox that letters can go from now, with its password. */
export interface OpenedMailbox {
  /** `mailboxFingerprint` of the very settings in `login`. */
  readonly fingerprint: string;
  readonly login: MailboxLogin;
}

/** Where the job that sends gets the mailbox from. It looks for none itself. */
export interface MailboxesToSendFrom {
  /**
   * The mailbox that somebody approved, by its `mailboxFingerprint`. Undefined when the person has none any
   * more that is the same, its password is gone or cannot be opened, or it has not passed its test as it is
   * saved now. Settings, password and test are from one moment, so a password never goes to another server
   * than the one that it was typed in for, and none is tried that was refused.
   */
  open(personId: PersonId, fingerprint: string): Promise<OpenedMailbox | undefined>;
}
