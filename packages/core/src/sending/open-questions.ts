import type { PersonId, RequestRef } from '../ids.js';
import type { JobHandler, JobHandlers, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import type { Logger } from '../ports/logger.js';
import type { SendingRepository } from '../ports/sending-repository.js';
import type { RequestReadModel } from '../requests/read-model.js';
import type { InDoubt, LetterInDoubt } from './sending.js';

export interface OpenQuestionsParts {
  readonly sendings: Pick<SendingRepository, 'listInDoubt'>;
  /** Also settles what upstream's record tells about letters in doubt. */
  readonly readModel: Pick<RequestReadModel, 'rebuild'>;
  readonly logger: Logger;
}

const FAILED: JobResult = { outcome: 'failed', failure: 'letters-in-doubt' };

/** What keeps each job from starting. A kind that is not here is kept by every letter in doubt. */
const KEPT_BY: Readonly<Partial<Record<Job['kind'], readonly InDoubt[]>>> = {
  // These may go on once the person has said something. `prepare` is told which letters may have gone,
  // and `chase` writes no letter that waited before.
  prepare: ['open'],
  chase: ['open'],
  read_replies: ['open'],
};
const ALL: readonly InDoubt[] = ['open', 'cannot-tell', 'to-mark'];

/**
 * Keeps every job of a person from starting while nobody knows whether a letter went: upstream would write
 * the same letter again, or send it a second time. Only the job goes that tells upstream what the person
 * has said.
 *
 * It has to be inside the guard of `RecordCheck`, because it reads the person's folder.
 */
export class OpenQuestions {
  constructor(private readonly parts: OpenQuestionsParts) {}

  guard(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        { run: (job, hold) => this.run(handler, job, hold) } satisfies JobHandler,
      ]),
    );
  }

  /** For `PrepareOptions.mayHaveGone`. */
  async mayHaveGone(personId: PersonId): Promise<readonly RequestRef[]> {
    const letters = await this.parts.sendings.listInDoubt(personId);
    return [...new Set(letters.map(({ ref }) => ref))];
  }

  private async run(handler: JobHandler, job: Job, hold: JobHold): Promise<JobResult> {
    const letters = await this.keepsBack(job);
    if (letters.length === 0) return handler.run(job, hold);
    this.parts.logger.warn(
      'A job was not done: nobody has said yet whether some letters of the person went. It can be started ' +
        'again once the person has answered that',
      { jobId: job.id, kind: job.kind, letters: letters.length },
    );
    return FAILED;
  }

  private async keepsBack({
    arguments: about,
    kind,
    personId,
  }: Job): Promise<readonly LetterInDoubt[]> {
    const { readModel, sendings } = this.parts;
    // One that names letters is about what somebody sent by hand. It would answer the question for them.
    if (kind === 'act' && about.action === 'mark-sent' && about.letters === undefined) return [];
    if ((await sendings.listInDoubt(personId)).length === 0) return [];
    // Upstream may have written down since what became of them.
    await readModel.rebuild(personId);
    const keepers = KEPT_BY[kind] ?? ALL;
    return (await sendings.listInDoubt(personId)).filter(({ state }) => keepers.includes(state));
  }
}
