import type { PersonId } from '../ids.js';
import { connectedSettings, type MailboxAsStored } from '../mailbox/connected-mailbox.js';
import type { Person } from '../people/person.js';
import type { Clock } from '../ports/clock.js';
import type { MailboxLookRepository } from '../ports/mailbox-look-repository.js';
import type { LastLook } from '../reading/last-look.js';

/** A round has its two steps on one day, and a job can wait for a while. */
const FRESH_FOR_MS = 12 * 60 * 60 * 1000;
/** Clocks are put right by a little all the time. */
const A_LITTLE_MS = 5 * 60 * 1000;

/** Whether this look read all replies, and that not long ago. One from after now was made with a wrong clock. */
export function isFresh(
  look: Pick<LastLook, 'gotToEnd' | 'startedAt'> | undefined,
  now: Date,
): boolean {
  if (look?.gotToEnd !== true) return false;
  const age = now.getTime() - look.startedAt.getTime();
  return age >= -A_LITTLE_MS && age <= FRESH_FOR_MS;
}

export interface MayRemindParts {
  readonly looks: Pick<MailboxLookRepository, 'find'>;
  readonly mailboxes: {
    listMailConnections(personId: PersonId): Promise<readonly MailboxAsStored[]>;
  };
  readonly clock: Clock;
}

/**
 * Whether the app may write reminders for somebody by itself. A reminder says that no answer came. So the
 * replies have to be read just now, or the person sends by hand and looks themselves.
 *
 * It is stricter than `RemindersWait`, which is for somebody who presses a button. Ask it when the job runs: it
 * may have waited, or come back with an older copy of the database.
 */
export class MayRemind {
  constructor(private readonly parts: MayRemindParts) {}

  async of({ id, sendsByHand }: Pick<Person, 'id' | 'sendsByHand'>): Promise<boolean> {
    const { clock, looks, mailboxes } = this.parts;
    const [mailbox] = await mailboxes.listMailConnections(id);
    if (mailbox === undefined) return sendsByHand;
    return connectedSettings(mailbox) !== undefined && isFresh(await looks.find(id), clock.now());
  }
}
