import { describeError } from '../errors/describe-error.js';
import type { PersonId } from '../ids.js';
import type { JobHandler, JobHandlers } from '../jobs/job-handler.js';
import { folderProblemCode } from '../people/person-folder.js';
import type { Logger } from '../ports/logger.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { RecordSizes } from '../ports/record-sizes.js';
import type { Timers } from '../ports/timers.js';
import type { ProblemCode } from '../problems/problems.js';

export interface LargeRecordsParts {
  readonly people: Pick<PersonRepository, 'listWithFolder'>;
  readonly sizes: RecordSizes;
  readonly timers: Pick<Timers, 'now'>;
  readonly logger: Logger;
}

const MIB = 1024 * 1024;
const WEEK_MS = 7 * 24 * 60 * 60_000;
/** An ordinary mail adds about 80 bytes, so this is over 13,000 of them, or a few that are not ordinary. */
const A_LOT = MIB;
const PROBLEM_CODE: ProblemCode = 'RECORD-03';
const NOT_LOOKED = 'The app could not look how large the record of the requests of a person is';

/**
 * Knows whose record gets so large that the app will not read it some day, and says so long before that: in
 * the log, on the overview of the person, and in the check of the settings. It only looks. No job waits for
 * it, ends because of it or ends in another way.
 *
 * It keeps what it has seen in memory, and sees it again with the first `look` after a start.
 */
export class LargeRecords {
  /** Of everybody whose record is large. */
  private readonly large = new Map<PersonId, number>();
  private readonly logged = new Map<PersonId, { readonly bytes: number; readonly at: number }>();

  constructor(private readonly parts: LargeRecordsParts) {}

  /** Asks no disk and no database, so a page never waits for it. It does not say who may know. */
  isLarge(personId: PersonId): boolean {
    return this.large.has(personId);
  }

  /** Undefined when no record is large. `bytes` is the size of the largest. */
  largest():
    { readonly people: number; readonly bytes: number; readonly limitBytes: number } | undefined {
    if (this.large.size === 0) return undefined;
    const bytes = Math.max(...this.large.values());
    return { people: this.large.size, bytes, limitBytes: this.parts.sizes.limitBytes };
  }

  /** Looks at the record of everybody. Fails only when nobody knows who there is. */
  async look(): Promise<void> {
    const ids = (await this.parts.people.listWithFolder()).map(({ id }) => id);
    for (const id of this.large.keys()) if (!ids.includes(id)) this.forget(id);
    const failures: unknown[] = [];
    for (const id of ids) {
      try {
        this.note(id, (await this.parts.sizes.sizeOf(id)) ?? 0);
      } catch (error) {
        failures.push(error);
      }
    }
    // One entry, because a disk that is gone is gone for everybody.
    const [first] = failures;
    if (failures.length > 0) this.notLooked(first, { people: failures.length });
  }

  /** The same handlers. It looks before and after each job, while the job still holds the person. */
  around(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        {
          run: async (job, hold) => {
            const { personId } = job;
            const readsMail = job.kind === 'read_replies';
            const before = readsMail ? await this.sizeOf(personId) : 'not-asked';
            try {
              return await handler.run(job, hold);
            } finally {
              // One entry is enough when neither look works.
              const bytes = await this.sizeOf(personId, before !== 'not-known');
              if (bytes !== 'not-known') {
                if (typeof before === 'number') this.compare(personId, before, bytes);
                this.note(personId, bytes);
              }
            }
          },
        } satisfies JobHandler,
      ]),
    );
  }

  /** Never fails. 0 when there is no record. */
  private async sizeOf(personId: PersonId, isLogged = true): Promise<number | 'not-known'> {
    try {
      return (await this.parts.sizes.sizeOf(personId)) ?? 0;
    } catch (error) {
      if (isLogged) this.notLooked(error, { personId });
      return 'not-known';
    }
  }

  private compare(personId: PersonId, before: number, bytes: number): void {
    const addedBytes = bytes - before;
    if (addedBytes <= A_LOT) return;
    const { logger, sizes } = this.parts;
    logger.warn(
      'One look for replies added a lot to the record of the requests of a person. Somebody should look ' +
        'for odd mails in that mailbox before more of them come',
      {
        personId,
        problemCode: PROBLEM_CODE,
        addedBytes,
        bytes,
        limitBytes: sizes.limitBytes,
      },
    );
  }

  private note(personId: PersonId, bytes: number): void {
    const { logger, sizes, timers } = this.parts;
    const { limitBytes } = sizes;
    if (bytes < limitBytes / 2) {
      this.forget(personId);
      return;
    }
    this.large.set(personId, bytes);
    // Not after every job, because it can stay like this for years. But somebody has to come across it.
    const last = this.logged.get(personId);
    const now = timers.now();
    if (last !== undefined && bytes < last.bytes + MIB && now < last.at + WEEK_MS) return;
    this.logged.set(personId, { bytes, at: now });
    logger.warn(
      'The record of the requests of a person is getting very large. Above the limit the app cannot read ' +
        'it, and then nothing works for that person',
      { personId, problemCode: PROBLEM_CODE, bytes, limitBytes },
    );
  }

  private forget(personId: PersonId): void {
    this.large.delete(personId);
    this.logged.delete(personId);
  }

  private notLooked(
    error: unknown,
    about: { readonly personId: PersonId } | { readonly people: number },
  ): void {
    const problemCode = folderProblemCode(error);
    this.parts.logger.warn(NOT_LOOKED, { problemCode, ...describeError(error), ...about });
  }
}
