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
   * more that is the same, or its password is gone or cannot be opened. Settings and password are from one
   * moment, so a password never goes to another server than the one that it was typed in for.
   */
  open(personId: PersonId, fingerprint: string): Promise<OpenedMailbox | undefined>;
}
