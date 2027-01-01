import type { AccessService, Actor } from '../access/authorise.js';
import type { PersonId } from '../ids.js';
import type { Refused } from '../people/people.js';
import type { Clock } from '../ports/clock.js';
import type { MailboxLookRepository } from '../ports/mailbox-look-repository.js';

export interface MailboxLooksParts {
  readonly repository: Pick<MailboxLookRepository, 'lookedMyself'>;
  readonly access: Pick<AccessService, 'authorise'>;
  readonly clock: Clock;
}

export type LookedMyselfResult =
  { readonly ok: true } | Refused | { readonly ok: false; readonly reason: 'only-the-owner' };

/** What a person says about a look into their mailbox. It asks the access check first, as `Replies` does. */
export class MailboxLooks {
  constructor(private readonly parts: MailboxLooksParts) {}

  /**
   * "I looked myself, there is no answer", so reminders do not wait any more for a look that failed. The next
   * look that fails ends that. Only the owner can say it: a helper does not know their mailbox, and only the
   * owner lets letters go. Where nothing waits, it changes nothing.
   */
  async lookedMyself(actor: Actor, personId: PersonId): Promise<LookedMyselfResult> {
    const { access, clock, repository } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    if (decision.via !== 'owner') return { ok: false, reason: 'only-the-owner' };
    await repository.lookedMyself(personId, clock.now());
    return { ok: true };
  }
}
