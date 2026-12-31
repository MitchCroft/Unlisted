import { asJobId } from '@unlisted/core';
import type {
  AccessDecision,
  AccessService,
  Actor,
  Clock,
  IdGenerator,
  JobArguments,
  JobId,
  JobKind,
  JobRepository,
  NewJob,
  PersonId,
} from '@unlisted/core';

/** `No` is why a `save` of the caller's own did not queue it. */
export type QueueResult<No extends string = never> =
  | { readonly queued: true; readonly jobId: JobId }
  | {
      readonly queued: false;
      readonly reason: No | Extract<AccessDecision, { readonly allowed: false }>['reason'];
    };

/** The way for requests to start a job. The runner picks it up within a few seconds. */
export class JobQueue {
  constructor(
    private readonly repository: JobRepository,
    private readonly access: AccessService,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  /**
   * Queues a job in the name of somebody who may manage the person. The runner checks that again when
   * the job runs. It does not limit how many jobs somebody queues, and does not join equal ones.
   *
   * Throws a `JobArgumentError` when `about` could hold personal data.
   */
  async add<No extends string = never>(
    actor: Actor,
    personId: PersonId,
    kind: JobKind,
    about: JobArguments = {},
    /** Queues it only when something else fits as well, in one step. Otherwise it says why not. */
    save: (job: NewJob) => Promise<No | undefined> = async (job) => {
      await this.repository.add(job);
      return undefined;
    },
  ): Promise<QueueResult<No>> {
    const decision = await this.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { queued: false, reason: decision.reason };
    const jobId = asJobId(this.ids.newId());
    try {
      const refusal = await save({
        id: jobId,
        personId,
        kind,
        arguments: about,
        requestedBy: actor.accountId,
        createdAt: this.clock.now(),
      });
      if (refusal !== undefined) return { queued: false, reason: refusal };
    } catch (error) {
      // It may have been saved, with only the answer lost. Told that it failed, people try again, and
      // the job would be there twice.
      if (!(await this.isQueued(personId, jobId))) throw error;
    }
    return { queued: true, jobId };
  }

  private async isQueued(personId: PersonId, jobId: JobId): Promise<boolean> {
    try {
      return (await this.repository.find(personId, jobId)) !== undefined;
    } catch {
      // Whoever asked gets the first error. This one would only say the same again.
      return false;
    }
  }
}
