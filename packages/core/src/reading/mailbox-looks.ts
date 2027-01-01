import type { AccessService, Actor } from '../access/authorise.js';
import type { JobId, PersonId } from '../ids.js';
import type { Refused } from '../people/people.js';
import type { Clock } from '../ports/clock.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { MailboxLookRepository } from '../ports/mailbox-look-repository.js';
import { mustRemindersWait } from './last-look.js';

export interface MailboxLooksParts {
  readonly repository: Pick<MailboxLookRepository, 'find' | 'lookedMyself'>;
  readonly jobs: Pick<JobRepository, 'listNewest'>;
  readonly access: Pick<AccessService, 'authorise'>;
  readonly clock: Clock;
}

export type LookedMyselfResult =
  | { readonly ok: true }
  | Refused
  | { readonly ok: false; readonly reason: 'only-the-owner' | 'another-look' };

/** Those that wait or run are among the newest. */
const MOST_RUNS = 100;
const ANOTHER_LOOK = { ok: false, reason: 'another-look' } as const;

/** What a person says about a look into their mailbox. It asks the access check first, as `Replies` does. */
export class MailboxLooks {
  constructor(private readonly parts: MailboxLooksParts) {}

  /**
   * "I looked myself, there is no answer", so reminders do not wait any more for this look, which failed. It is
   * the one that was on the screen: when another look has begun since, or this one is still on, a company may
   * have answered after the owner looked, so it does not count. Only the owner can say it: a helper does not
   * know their mailbox, and only the owner lets letters go.
   */
  async lookedMyself(actor: Actor, personId: PersonId, look: JobId): Promise<LookedMyselfResult> {
    const { access, clock, jobs, repository } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    if (decision.via !== 'owner') return { ok: false, reason: 'only-the-owner' };
    if (await isLookOn(jobs, personId, look)) return ANOTHER_LOOK;
    if (await repository.lookedMyself(personId, look, clock.now())) return { ok: true };
    // A second press, or a look that got to its end after all.
    const last = await repository.find(personId);
    return last?.jobId === look && !mustRemindersWait(last) ? { ok: true } : ANOTHER_LOOK;
  }
}

/** Whether this look still waits or runs, so that nobody can say yet that it failed. */
export async function isLookOn(
  jobs: Pick<JobRepository, 'listNewest'>,
  personId: PersonId,
  look: JobId,
): Promise<boolean> {
  const job = (await jobs.listNewest(personId, MOST_RUNS)).find(({ id }) => id === look);
  return job?.state === 'queued' || job?.state === 'running';
}
