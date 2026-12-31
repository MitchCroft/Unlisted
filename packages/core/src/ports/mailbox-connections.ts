import type { PersonId } from '../ids.js';

/** The mailboxes that people have connected. */
export interface MailboxConnections {
  /**
   * The mail server refused the password of this person in a job that began at `jobStartedAt`. The mailbox
   * then needs a new connection, and no job uses it before that.
   *
   * It can come late and more than once. So it changes nothing when the mailbox was connected again after
   * that job began, or is gone. `jobStartedAt` is undefined when nobody knows it any more.
   */
  needsNewConnection(personId: PersonId, jobStartedAt: Date | undefined): Promise<void>;
}
