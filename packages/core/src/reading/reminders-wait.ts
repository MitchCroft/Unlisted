import type { PersonId } from '../ids.js';
import type { MailboxLookRepository } from '../ports/mailbox-look-repository.js';
import { mustRemindersWait } from './last-look.js';

export interface RemindersWaitParts {
  readonly looks: Pick<MailboxLookRepository, 'find'>;
  readonly mailboxes: {
    listMailConnections(personId: PersonId): Promise<readonly unknown[]>;
  };
}

/**
 * Whether reminders and final notices of a person wait, because the last look for replies failed
 * (`mustRemindersWait`). Writing, approving, sending and the page all ask here, so they agree. For somebody
 * without a mailbox nothing waits: they look themselves in any case.
 */
export class RemindersWait {
  constructor(private readonly parts: RemindersWaitParts) {}

  async of(personId: PersonId): Promise<boolean> {
    const { looks, mailboxes } = this.parts;
    if (!mustRemindersWait(await looks.find(personId))) return false;
    return (await mailboxes.listMailConnections(personId)).length > 0;
  }
}
