import type { Actor } from '../access/authorise.js';
import type { PersonId } from '../ids.js';
import type { JobHandler, JobHandlers, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import { describeError } from '../people/person-folder.js';
import type { Logger } from '../ports/logger.js';
import type { OpenJobs } from '../ports/open-jobs.js';
import { PersonFolderError } from '../ports/person-folders.js';
import type {
  RecordMark,
  RequestRepository,
  StoredMark,
  StoredRequests,
} from '../ports/request-repository.js';
import type { Timers } from '../ports/timers.js';
import { UpstreamError, type UpstreamGateway, type UpstreamRecord } from '../ports/upstream.js';
import { whyNotNewest } from '../requests/changes.js';
import { fromRecord } from '../requests/from-record.js';
import type { RebuildProblem, RequestReadModel } from '../requests/read-model.js';

export interface RecordCheckParts {
  readonly gateway: Pick<UpstreamGateway, 'readRecord'>;
  readonly repository: Pick<RequestRepository, 'load' | 'replaceMark'>;
  readonly readModel: Pick<RequestReadModel, 'rebuild'>;
  readonly jobs: OpenJobs;
  readonly timers: Timers;
  readonly logger: Logger;
}

/** Why the jobs of a person are stopped. */
export type RecordProblem =
  /** There is no record any more, although there was one. */
  | 'lost'
  /** The app saw something in the record before that is not in this one. */
  | 'older'
  /** It is not the one that the last job left. Nobody can say more. */
  | 'other'
  /** The last job was cut off, so nobody knows what the record should be. */
  | 'cut-off'
  /** There is a record, and the app does not know that any job left one. */
  | 'unknown'
  /** What the app remembers is damaged. */
  | 'damaged';

interface Refused {
  readonly ok: false;
  readonly reason:
    | 'only-admins'
    | 'no_such_person'
    /** The folder or the record cannot be read, and the log says why. There is nothing to use. */
    | 'cannot-read'
    /** A job of the person still waits or runs. Those that wait fail by themselves. Try again later. */
    | 'jobs-left';
}

export type LookResult =
  | Refused
  /** The person's jobs are not stopped. */
  | { readonly ok: true; readonly problem: undefined }
  | {
      readonly ok: true;
      readonly problem: RecordProblem;
      /** Of the record that is there. Undefined when there is none. */
      readonly fingerprint: string | undefined;
    };

export type UseResult =
  | { readonly ok: true }
  | Refused
  | {
      readonly ok: false;
      readonly reason:
        | 'not-stopped'
        /** The folder is not as it was shown any more. Look again. */
        | 'changed-since'
        /** From `rebuild`, and in the log. */
        | RebuildProblem;
    };

const START = 'No job starts for a person: ';
const CONFIRM = 'or let an admin say "use what is there"';
const MESSAGES: Readonly<Record<RecordProblem, string>> = {
  lost:
    `${START}the record of their requests is gone from their folder. Check that the disk with the ` +
    `folders is there, and restore the folder from the newest backup, ${CONFIRM}. The person then ` +
    'counts as new, and every company is written to again',
  older:
    `${START}the record in their folder is older than what the app read before. Check that the right ` +
    `disk is there and that no older copy was put back. Restore the newest copy, ${CONFIRM}. Companies ` +
    'that got a letter since that copy may then get another one',
  other:
    `${START}the record in their folder is another one than the last job left. Another copy may have ` +
    'been put there, or the database may be older than the folder. Restore both from the same backup, ' +
    CONFIRM,
  'cut-off':
    `${START}their last job was cut off, so the app does not know how it left their folder. If the ` +
    'folder was not restored since, nothing newer exists: let an admin say "use what is there". If it ' +
    'was, companies may get a second letter',
  unknown:
    `${START}their folder has a record that the database knows nothing about. The database may be older ` +
    `than the folder. Restore both from the same backup, ${CONFIRM}`,
  damaged:
    `${START}the database entry by which the app recognises the record in their folder is damaged. Check ` +
    `that the folder is the newest one. Restore the database, ${CONFIRM}`,
};

/** What a look at a person found. */
interface Found {
  readonly mark: StoredMark;
  readonly fingerprint: string | undefined;
  readonly problem: RecordProblem | undefined;
}
type JobMark = Extract<RecordMark, { readonly kind: 'job' }>;

const FAILED: JobResult = { outcome: 'failed' };
const TRY_AGAIN_MS = 2_000;

/**
 * Lets a job start only when the person's folder has the record that their last job left there
 * (docs/design.md, isolation rule 7). In an older copy, companies that were written to since look as if
 * they were not, and upstream would write to them again.
 *
 * While a job runs, the mark of the record is the job and no fingerprint. So whatever ends the app
 * in between, the person's jobs stop. A fingerprint from before that job would let the last backup
 * through, which has the same one.
 *
 * So whatever starts upstream for a person belongs in a guarded job. After anything else that changes the
 * record, their jobs stop.
 *
 * One is enough for as long as the app runs. It remembers which problems are in the log already.
 */
export class RecordCheck {
  private readonly reported = new Map<PersonId, string>();

  constructor(private readonly parts: RecordCheckParts) {}

  /**
   * The same handlers, with this check around each. Whatever else belongs to a job and reads or changes
   * the person's folder or their stored requests, such as `RequestReadModel.rebuild`, has to be inside.
   */
  guard(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        { run: (job, hold) => this.run(handler, job, hold) } satisfies JobHandler,
      ]),
    );
  }

  /** Whether the person's jobs are stopped, and why, for the page of an admin. */
  async look(actor: Actor, personId: PersonId): Promise<LookResult> {
    const found = await this.findFor(actor, personId);
    if ('ok' in found) return found;
    const { problem, fingerprint } = found;
    if (problem === undefined) return { ok: true, problem };
    if (await this.parts.jobs.hasOpenJobs(personId)) return JOBS_LEFT;
    return { ok: true, problem, fingerprint };
  }

  /**
   * "Use what is there": an admin has looked at the folder, and the person's jobs go on from it.
   * `shown` is the fingerprint from `look`, so nobody agrees to a folder that they have not seen.
   *
   * The stored requests are replaced by what is there. The letters that went stay. What waits there has
   * to be looked at again before it goes: no job from before is left by then, and an approval is good for
   * one job.
   *
   * Throws only the errors of the database. Then the jobs are still stopped, or all of this is done.
   */
  async useWhatIsThere(
    actor: Actor,
    personId: PersonId,
    shown: string | undefined,
  ): Promise<UseResult> {
    const { jobs, logger, readModel, repository } = this.parts;
    const found = await this.findFor(actor, personId);
    if ('ok' in found) return found;
    const { mark, fingerprint, problem } = found;
    if (problem === undefined) return { ok: false, reason: 'not-stopped' };
    if (fingerprint !== shown) return CHANGED_SINCE;
    // After the look. A job that was at work then has either not ended, or has changed the mark.
    if (await jobs.hasOpenJobs(personId)) return JOBS_LEFT;
    // The mark comes last. If anything fails before it, the jobs are still stopped.
    const rebuilt = await readModel.rebuild(personId, { acceptOlder: true });
    if (!rebuilt.ok) return { ok: false, reason: rebuilt.problem };
    if (!(await repository.replaceMark(personId, mark, markOf(fingerprint)))) return CHANGED_SINCE;
    this.reported.delete(personId);
    logger.info('An admin said "use what is there" for a person. Their jobs can start again', {
      personId,
      problem,
    });
    return { ok: true };
  }

  private async run(handler: JobHandler, job: Job, hold: JobHold): Promise<JobResult> {
    const { logger, repository } = this.parts;
    const { id: jobId, personId } = job;
    // What this throws goes to the runner, which logs it.
    const found = await this.find(personId);
    // The person was deleted, and the job with them. The runner says that its end was not saved.
    if (found === undefined) return FAILED;
    const { mark, fingerprint, problem } = found;
    if (problem !== undefined) {
      this.report(personId, MESSAGES[problem]);
      return FAILED;
    }
    this.reported.delete(personId);
    const own: JobMark = {
      kind: 'job',
      jobId,
      ...(fingerprint === undefined ? {} : { before: fingerprint }),
    };
    // Stays true when the database fails: the mark may be saved all the same.
    let isMarked = true;
    try {
      isMarked = await repository.replaceMark(personId, mark, own);
      if (isMarked) return await handler.run(job, hold);
      logger.warn(
        'A job did not start: something else changed what the app remembers of the folder of the ' +
          'person at the same time',
        { personId, jobId },
      );
      return FAILED;
    } finally {
      if (isMarked) await this.noteEnd(personId, own);
    }
  }

  /**
   * Notes how the job left the record, also when it failed. Never fails itself: what came of the job
   * stays what it is. When it cannot be noted, the mark of the job stays and the person's jobs stop.
   *
   * Tries until the database answers, as the runner does with the end of the job right after this. Until
   * then no other job of the person starts. If the app ends before, that is a job that was cut off.
   */
  private async noteEnd(personId: PersonId, own: JobMark): Promise<void> {
    const { logger, repository, timers } = this.parts;
    let left: RecordMark | undefined;
    for (let isLogged = false; ; isLogged = true) {
      try {
        // Once it is read it stays. A copy that somebody puts there meanwhile is not what the job left.
        left ??= await this.readEnd(personId, own);
        // False when the person is gone, or when the database has lost the mark of the job. Then the
        // next job finds another record than the one that is remembered.
        if (left !== undefined) await repository.replaceMark(personId, own, left);
        return;
      } catch (error) {
        if (!isLogged) {
          logger.warn(
            'The database did not let the app note how a job left the folder of a person. Trying again ' +
              'until it does. No other job starts for them before that. If the app stops first, an ' +
              'admin has to say "use what is there"',
            { personId, ...describeError(error) },
          );
        }
      }
      await new Promise<void>((resolve) => {
        timers.after(TRY_AGAIN_MS, resolve);
      });
    }
  }

  /**
   * How the job left the record. Undefined when the person's jobs stop, and the log says why, or when
   * there is no such person any more. Throws when the database fails, which knows about the folder.
   */
  private async readEnd(personId: PersonId, own: JobMark): Promise<RecordMark | undefined> {
    let fingerprint: string | undefined;
    try {
      ({ fingerprint } = await this.parts.gateway.readRecord(personId));
    } catch (error) {
      if (!isAboutFolder(error)) throw error;
      const isDeleted = error instanceof PersonFolderError && error.problem === 'unknown-person';
      // The person was deleted during the job. Nothing is left to look after.
      if (isDeleted) return undefined;
      this.report(
        personId,
        'The record in the folder of a person cannot be read after a job. No job starts for them until ' +
          'it can be read and an admin has said "use what is there"',
        error,
      );
      return undefined;
    }
    if (fingerprint === undefined && own.before !== undefined) {
      this.report(personId, MESSAGES.lost);
      return undefined;
    }
    return markOf(fingerprint);
  }

  private async findFor(actor: Actor, personId: PersonId): Promise<Found | Refused> {
    if (actor.role !== 'admin') return { ok: false, reason: 'only-admins' };
    const stored = await this.parts.repository.load(personId);
    if (stored === undefined) return { ok: false, reason: 'no_such_person' };
    try {
      return compare(stored, await this.parts.gateway.readRecord(personId));
    } catch (error) {
      if (!isAboutFolder(error)) throw error;
      this.report(
        personId,
        'The record in the folder of a person cannot be read. No job starts for them until it can be',
        error,
      );
      return { ok: false, reason: 'cannot-read' };
    }
  }

  private async find(personId: PersonId): Promise<Found | undefined> {
    const stored = await this.parts.repository.load(personId);
    if (stored === undefined) return undefined;
    return compare(stored, await this.parts.gateway.readRecord(personId));
  }

  /** Each problem of a person is in the log once, until a job has started again. */
  private report(personId: PersonId, message: string, error?: unknown): void {
    const fields = error === undefined ? {} : describeError(error);
    const entry = JSON.stringify([message, fields]);
    if (this.reported.get(personId) === entry) return;
    this.reported.set(personId, entry);
    this.parts.logger.error(message, { personId, ...fields });
  }
}

const JOBS_LEFT = { ok: false, reason: 'jobs-left' } as const;
const CHANGED_SINCE = { ok: false, reason: 'changed-since' } as const;

/** False for what the database throws when the gateway asks it for the folder of the person. */
const isAboutFolder = (error: unknown): boolean =>
  error instanceof PersonFolderError || error instanceof UpstreamError;

const markOf = (fingerprint: string | undefined): RecordMark =>
  fingerprint === undefined ? { kind: 'none' } : { kind: 'left', fingerprint };

const WITHOUT_RULE: Readonly<Record<StoredMark['kind'], RecordProblem>> = {
  none: 'unknown',
  left: 'other',
  job: 'cut-off',
  damaged: 'damaged',
};

function compare(stored: StoredRequests, record: UpstreamRecord): Found {
  const { mark } = stored;
  const { fingerprint } = record;
  // Only this decides. What the app knows about the requests says why, as far as it can.
  const isAsLeft =
    mark.kind === 'none'
      ? fingerprint === undefined
      : mark.kind === 'left' && mark.fingerprint === fingerprint;
  const problem = isAsLeft
    ? undefined
    : (whyNotNewest(stored, record, fromRecord(record)) ?? WITHOUT_RULE[mark.kind]);
  return { mark, fingerprint, problem };
}
