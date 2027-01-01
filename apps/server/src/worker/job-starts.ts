import {
  Allowance,
  type AccessService,
  type Actor,
  type JobArguments,
  type JobKind,
  type NewJob,
  type PersonId,
  type Timers,
} from '@unlisted/core';
import type { JobQueue, QueueResult } from '@unlisted/jobs';

/**
 * What a request can start by itself. `send_approved` is not among them: only an approval queues it, in one
 * step with what was approved (`Sendings.approve`), and one that comes from elsewhere sends nothing.
 */
export type StartableKind = Extract<JobKind, 'update_profile' | 'prepare' | 'act' | 'read_replies'>;

/** So many jobs of a person at once, and then one more every 5 minutes. */
export const STARTS = { atOnce: 12, inMs: 60 * 60_000 } as const;

/**
 * Looks for replies count by themselves: each signs in at the mail server of the person, which may lock them out
 * after too many. 3 at once, and then one every 20 minutes.
 */
export const LOOKS = { atOnce: 3, inMs: 60 * 60_000 } as const;

export type StartResult<No extends string = never> =
  | QueueResult<No>
  /** For this person, too many were started. Another one can be after so many seconds. */
  | { readonly queued: false; readonly reason: 'too-often'; readonly seconds: number };

/**
 * The only way for a request to start a job, except for the test of a mailbox (`Mailboxes`). Each job takes one of the few places that everybody shares,
 * and most ask the servers of others for the list of companies, so nobody can start any number of them.
 *
 * It counts in the memory of this process. A restart clears it, and two processes count by themselves.
 */
export class JobStarts {
  private readonly starts = new Allowance(STARTS.atOnce, STARTS.inMs);
  private readonly looks = new Allowance(LOOKS.atOnce, LOOKS.inMs);

  constructor(
    private readonly queue: Pick<JobQueue, 'add'>,
    private readonly access: Pick<AccessService, 'authorise'>,
    private readonly timers: Pick<Timers, 'now'>,
  ) {}

  /** As `JobQueue.add`. */
  async add<No extends string = never>(
    actor: Actor,
    personId: PersonId,
    kind: StartableKind,
    about: JobArguments = {},
    save?: (job: NewJob) => Promise<No | undefined>,
  ): Promise<StartResult<No>> {
    // First, although the queue asks again: a wait would tell a stranger that somebody is at work there.
    const decision = await this.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { queued: false, reason: decision.reason };
    const allowance = kind === 'read_replies' ? this.looks : this.starts;
    const now = this.timers.now();
    const waitMs = allowance.waitFor(personId, now);
    if (waitMs > 0) {
      return { queued: false, reason: 'too-often', seconds: Math.ceil(waitMs / 1000) };
    }
    // Before the job is there, so that many at the same moment do not get through.
    allowance.take(personId, now);
    let isQueued = false;
    try {
      const result = await this.queue.add(actor, personId, kind, about, save);
      isQueued = result.queued;
      return result;
    } finally {
      if (!isQueued) allowance.giveBack(personId);
    }
  }
}
