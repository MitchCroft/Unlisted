import type { JobId, PersonId } from '../ids.js';
import type { LastLook } from '../reading/last-look.js';

/**
 * How the last look into the mailbox of each person went. It does not check who may see what: ask
 * `AccessService` first. It goes when the person is deleted.
 */
export interface MailboxLookRepository {
  /**
   * Undefined when there was none, or when there is no such person. When what is stored is damaged, this
   * says that the look failed, so that no reminder goes by mistake. The next look repairs it.
   */
  find(personId: PersonId): Promise<LastLook | undefined>;
  /**
   * In place of the one before, and of what the owner said about that one. Save one that has not got to its
   * end before the mailbox is opened. False when there is no such person.
   */
  save(personId: PersonId, look: Omit<LastLook, 'lookedMyselfAt'>): Promise<boolean>;
  /**
   * The owner looked themselves after this look had failed. False, and nothing changes, when the last look is
   * another one, or when reminders do not wait for it. A time that is damaged is replaced.
   */
  lookedMyself(personId: PersonId, look: JobId, at: Date): Promise<boolean>;
}
