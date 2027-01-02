import { describeError } from '../errors/describe-error.js';
import type { JobHandlers, JobHold } from '../jobs/job-handler.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { Logger } from '../ports/logger.js';
import type { RequestRepository } from '../ports/request-repository.js';
import type { UpstreamGateway } from '../ports/upstream.js';

export interface ListNotCoveredParts {
  readonly gateway: Pick<UpstreamGateway, 'listNotCovered' | 'readRecord'>;
  readonly requests: Pick<RequestRepository, 'saveNotCovered'>;
  readonly logger: Logger;
}

/** After these, the place, the address of a company or the list of companies can be another one. */
const CHANGES_COVER: readonly JobKind[] = [
  'update_profile',
  'prepare',
  'send_approved',
  'act',
  'read_replies',
];

/**
 * Upstream sends nothing to a company that it has no checked way for, and its record does not say which those
 * are. So each job that can change them asks at its end, and the app keeps the answer for the pages.
 *
 * Nothing here changes how a job ends. Without an answer, the last one stays until the next such job. It asks
 * after a job that failed too, because that one can have changed the record before.
 */
export class ListNotCovered {
  constructor(private readonly parts: ListNotCoveredParts) {}

  around(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        CHANGES_COVER.some((each) => each === kind)
          ? {
              run: async (job: Job, hold: JobHold) => {
                try {
                  return await handler.run(job, hold);
                } finally {
                  await this.list(job, hold);
                }
              },
            }
          : handler,
      ]),
    );
  }

  private async list({ id: jobId, personId }: Job, hold: JobHold): Promise<void> {
    const { gateway, logger, requests } = this.parts;
    try {
      // Another job can have the person by now, and this one would undo what that has found.
      if (hold.stop.aborted || !(await hold.confirm())) return;
      const isNoneThere = (await gateway.readRecord(personId)).requests.length === 0;
      const refs = isNoneThere ? [] : await gateway.listNotCovered(personId, hold.stop);
      await requests.saveNotCovered(personId, refs);
    } catch (error) {
      logger.warn(
        'The app could not ask the removal tool which companies it has no checked way for. What was known stays ' +
          'until the next job of the person',
        { jobId, personId, ...describeError(error), problemCode: 'JOB-07' },
      );
    }
  }
}
