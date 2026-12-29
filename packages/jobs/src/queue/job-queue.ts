import { asJobId, checkJobArguments } from '@unlisted/core';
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
  PersonId,
} from '@unlisted/core';

export type QueueResult =
  | { readonly queued: true; readonly jobId: JobId }
  | {
      readonly queued: false;
      readonly reason: Extract<AccessDecision, { readonly allowed: false }>['reason'];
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
   * Throws `JobArgumentError` when `about` holds anything but references and fingerprints.
   */
  async add(
    actor: Actor,
    personId: PersonId,
    kind: JobKind,
    about: JobArguments = {},
  ): Promise<QueueResult> {
    checkJobArguments(about);
    const decision = await this.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { queued: false, reason: decision.reason };
    const jobId = asJobId(this.ids.newId());
    try {
      await this.repository.add({
        id: jobId,
        personId,
        kind,
        arguments: about,
        requestedBy: actor.accountId,
        createdAt: this.clock.now(),
      });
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
      return false;
    }
  }
}
