import type { Actor } from '../access/authorise.js';
import { asAuditEntryId } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { JobId, PersonId } from '../ids.js';
import type { JobHandler, JobHandlers, JobHold, JobResult } from '../jobs/job-handler.js';
import { jobFailureOf, type JobFailure } from '../jobs/job-failure.js';
import type { Job } from '../jobs/job.js';
import type { Holds } from '../on-hold/hold-messages.js';
import type { Clock } from '../ports/clock.js';
import type { FolderDetails } from '../ports/folder-details.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { Logger } from '../ports/logger.js';
import type { OpenJobs } from '../ports/open-jobs.js';
import { PersonFolderError } from '../ports/person-folders.js';
import type {
  RecordMark,
  RequestRepository,
  StoredMark,
  StoredRequests,
} from '../ports/request-repository.js';
import type { UpstreamGateway, UpstreamRecord } from '../ports/upstream.js';
import { problemCodeOf, type ProblemCode } from '../problems/problems.js';
import { whyNotNewest } from '../requests/changes.js';
import { fromRecord } from '../requests/from-record.js';
import {
  isAboutFolder,
  type RebuildProblem,
  type RequestReadModel,
} from '../requests/read-model.js';
import { isAsLeft, markOf, type LeftRecord, type RunRecords } from './run-records.js';

export interface RecordCheckParts {
  readonly gateway: Pick<UpstreamGateway, 'readRecord'>;
  readonly repository: Pick<RequestRepository, 'load' | 'replaceMark'>;
  readonly readModel: Pick<RequestReadModel, 'rebuild'>;
  readonly jobs: OpenJobs;
  /** The one that the gateway tells of each call of upstream. */
  readonly runs: RunRecords;
  readonly folderDetails: Pick<FolderDetails, 'noteVersion'>;
  readonly holds: Holds;
  readonly clock: Clock;
  readonly ids: IdGenerator;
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
      /** The day of its newest entry, such as `2026-12-01`. Undefined when none has one. */
      readonly lastEntryOn: string | undefined;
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
  readonly lastEntryOn: string | undefined;
}
type JobMark = Extract<RecordMark, { readonly kind: 'job' }>;
/** A job that has done its work, and how it left the record. The database does not know it yet. */
interface Unsaved {
  readonly personId: PersonId;
  readonly own: JobMark;
  readonly left: LeftRecord;
  tries: number;
}

/** Upstream was not called. */
const refused = (failure: JobFailure): JobResult => ({ outcome: 'failed', failure });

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
  private readonly unsaved = new Map<JobId, Unsaved>();

  constructor(private readonly parts: RecordCheckParts) {}

  /**
   * The same handlers and the same queue with this check around them, both for one `JobRunner`. Whatever
   * else belongs to a job and reads or changes the person's folder or their stored requests, such as
   * `RequestReadModel.rebuild`, has to be inside its handler.
   *
   * How a job left the record is saved right before the end of the job. The runner tries that until the
   * database answers. It has counted the job as ended by then, so however long this takes, the job is not
   * told to stop and keeps its result, and no other job of the person starts.
   */
  guard(
    handlers: JobHandlers,
    queue: JobRepository,
  ): { readonly handlers: JobHandlers; readonly repository: JobRepository } {
    return {
      handlers: Object.fromEntries(
        Object.entries(handlers).map(([kind, handler]) => [
          kind,
          { run: (job, hold) => this.run(handler, job, hold) } satisfies JobHandler,
        ]),
      ),
      repository: {
        add: (job) => queue.add(job),
        find: (personId, jobId) => queue.find(personId, jobId),
        listNewest: (personId, atMost) => queue.listNewest(personId, atMost),
        claimNext: (claim) => queue.claimNext(claim),
        tryToSave: (except) => queue.tryToSave(except),
        listRunning: () => queue.listRunning(),
        beat: (start) => queue.beat(start),
        finish: async (start, end) => {
          await this.saveLeft(start.id);
          return queue.finish(start, end);
        },
        failAbandoned: (job, at, failure) => queue.failAbandoned(job, at, failure),
        listUntold: () => queue.listUntold(),
        lastTold: (personId, failure, now) => queue.lastTold(personId, failure, now),
        markTold: (jobId, at) => queue.markTold(jobId, at),
      },
    };
  }

  /** Whether the person's jobs are stopped, and why, for the page of an admin. */
  async look(actor: Actor, personId: PersonId): Promise<LookResult> {
    const found = await this.findFor(actor, personId);
    if ('ok' in found) return found;
    const { problem, fingerprint, lastEntryOn } = found;
    if (problem === undefined) return { ok: true, problem };
    if (await this.parts.jobs.hasOpenJobs(personId)) return JOBS_LEFT;
    return { ok: true, problem, fingerprint, lastEntryOn };
  }

  /**
   * Why the person's jobs are stopped, for whoever may see the person. Ask `AccessService` first: this does
   * not. Undefined when they are not stopped, and while a job waits or runs, because it changes the record.
   * A folder that cannot be read counts as `lost`: in both cases nothing goes on until it is there again.
   */
  async problemOf(personId: PersonId): Promise<RecordProblem | undefined> {
    const first = await this.problemNow(personId);
    if (first === undefined || (await this.parts.jobs.hasOpenJobs(personId))) return undefined;
    // A job that ended since the first look has left another mark, and one that began has its own.
    const second = await this.problemNow(personId);
    return second?.found === first.found ? second.problem : undefined;
  }

  /**
   * "Use what is there": an admin has looked at the folder, and the person's jobs go on from it.
   * `shown` is the fingerprint from `look`, so nobody agrees to a folder that they have not seen.
   *
   * The stored requests are replaced by what is there. The letters that went stay. What waits there has
   * to be looked at again before it goes: no job from before is left by then, and an approval is good for
   * one job. The person is told what a job did that was cut off, and nothing of any other difference.
   *
   * Throws only the errors of the database. Then the jobs are still stopped, or all of this is done.
   */
  async useWhatIsThere(
    actor: Actor,
    personId: PersonId,
    shown: string | undefined,
  ): Promise<UseResult> {
    const { clock, folderDetails, holds, ids, jobs, logger, readModel, repository } = this.parts;
    const found = await this.findFor(actor, personId);
    if ('ok' in found) return found;
    const { mark, fingerprint, problem } = found;
    if (problem === undefined) return { ok: false, reason: 'not-stopped' };
    if (fingerprint !== shown) return CHANGED_SINCE;
    // After the look. A job that was at work then has either not ended, or has changed the mark.
    if (await jobs.hasOpenJobs(personId)) return JOBS_LEFT;
    // The mark comes last. If anything fails before it, the jobs are still stopped.
    const rebuilt = await readModel.rebuild(personId, {
      acceptOlder: true,
      ...(mark.kind === 'job' ? { tell: { jobId: mark.jobId } } : {}),
    });
    if (!rebuilt.ok) return { ok: false, reason: rebuilt.problem };
    // After an older database was put back, the letters there can have later details than it says.
    await folderDetails.noteVersion(personId, undefined);
    const isDone = await repository.replaceMark(personId, mark, markOf(fingerprint), {
      entry: {
        id: asAuditEntryId(ids.newId()),
        personId,
        accountId: actor.accountId,
        action: 'used-what-is-there',
        details: { problem },
      },
      at: clock.now(),
    });
    if (!isDone) return CHANGED_SINCE;
    this.reported.delete(personId);
    logger.info('An admin said "use what is there" for a person. Their jobs can start again', {
      personId,
      problem,
    });
    await holds.over(personId);
    return { ok: true };
  }

  private async run(handler: JobHandler, job: Job, hold: JobHold): Promise<JobResult> {
    const { holds, logger, repository, runs } = this.parts;
    const { id: jobId, personId } = job;
    // What this throws goes to the runner, which logs it.
    const found = await this.find(personId).catch(async (error: unknown) => {
      if (jobFailureOf(error) === 'folder') await holds.stopped(personId, jobId);
      throw error;
    });
    // The person was deleted, and the job with them. The runner says that its end was not saved.
    if (found === undefined) return refused('not-started');
    const { mark, fingerprint, problem } = found;
    if (problem !== undefined) {
      this.report(personId, MESSAGES[problem]);
      await holds.stopped(personId, jobId);
      return refused('folder');
    }
    this.reported.delete(personId);
    await holds.over(personId);
    const own: JobMark = {
      kind: 'job',
      jobId,
      ...(fingerprint === undefined ? {} : { before: fingerprint }),
    };
    // Stays true when the database fails: the mark may be saved all the same.
    let isMarked = true;
    try {
      isMarked = await repository.replaceMark(personId, mark, own);
      if (isMarked) {
        runs.begin(personId, fingerprint);
        return await handler.run(job, hold);
      }
      logger.warn(
        'A job did not start: something else changed what the app remembers of the folder of the ' +
          'person at the same time',
        { personId, jobId },
      );
      return refused('not-started');
    } finally {
      if (isMarked) {
        const left = runs.end(personId) ?? markOf(fingerprint);
        this.unsaved.set(jobId, { personId, own, left, tries: 0 });
      }
    }
  }

  /**
   * Saves how the job left the record, also when it failed. When upstream left none, or one that cannot
   * be read, the mark of the job stays, and the person's jobs stop.
   *
   * Throws what the database throws, and can then be called again. If the app stops before that, it is as
   * for a job that was cut off.
   */
  private async saveLeft(jobId: JobId): Promise<void> {
    const job = this.unsaved.get(jobId);
    if (job === undefined) return;
    const { logger, repository } = this.parts;
    const { personId, own, left } = job;
    job.tries += 1;
    // Why is in the log already: the runner logs what the first try threw, or that it took too long.
    if (job.tries === 2) {
      logger.warn(
        'The database did not let the app note how a job left the folder of a person. Trying again ' +
          'until it does. No other job starts for them before that. If the app stops first, an ' +
          'admin has to say "use what is there"',
        { personId },
      );
    }
    if (left.kind === 'none' || left.kind === 'left') {
      // False when the person is gone, or when the database has lost the mark of the job. Then the next
      // job finds another record than the one that is remembered.
      await repository.replaceMark(personId, own, left);
    } else if ((await repository.load(personId)) !== undefined) {
      // Otherwise the person was deleted during the job. Nothing is left to look after.
      if (left.kind === 'lost') this.report(personId, MESSAGES.lost);
      else {
        this.report(
          personId,
          'The record in the folder of a person cannot be read after a job. No job starts for them ' +
            'until it can be read and an admin has said "use what is there"',
          left.error,
        );
      }
      await this.parts.holds.stopped(personId, jobId);
    }
    this.unsaved.delete(jobId);
  }

  private async findFor(actor: Actor, personId: PersonId): Promise<Found | Refused> {
    if (actor.role !== 'admin') return { ok: false, reason: 'only-admins' };
    return this.findOrRefuse(personId);
  }

  /** `found` is another one when the mark or the record is. */
  private async problemNow(
    personId: PersonId,
  ): Promise<{ readonly problem: RecordProblem; readonly found: string } | undefined> {
    const found = await this.findOrRefuse(personId);
    if ('ok' in found) {
      const { reason } = found;
      return reason === 'cannot-read' ? { problem: 'lost', found: reason } : undefined;
    }
    const { mark, fingerprint, problem } = found;
    return problem && { problem, found: JSON.stringify([mark, fingerprint]) };
  }

  private async findOrRefuse(personId: PersonId): Promise<Found | Refused> {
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
    const fields = {
      ...(error === undefined ? {} : describeError(error)),
      problemCode: codeOf(error),
    };
    const entry = JSON.stringify([message, fields]);
    if (this.reported.get(personId) === entry) return;
    this.reported.set(personId, entry);
    this.parts.logger.error(message, { personId, ...fields });
  }
}

/** Of the problem behind it, where that has an own way to fix it. */
function codeOf(error: unknown): ProblemCode {
  if (error instanceof PersonFolderError) {
    if (error.problem === 'disk') return 'DISK-01';
    return error.affects === 'everybody' ? 'DISK-02' : 'RECORD-02';
  }
  const own = problemCodeOf(error);
  return own === 'APP-01' ? 'RECORD-02' : own;
}

const JOBS_LEFT = { ok: false, reason: 'jobs-left' } as const;
const CHANGED_SINCE = { ok: false, reason: 'changed-since' } as const;

const WITHOUT_RULE: Readonly<Record<StoredMark['kind'], RecordProblem>> = {
  none: 'unknown',
  left: 'other',
  job: 'cut-off',
  damaged: 'damaged',
};

function compare(stored: StoredRequests, record: UpstreamRecord): Found {
  const { mark } = stored;
  const { fingerprint } = record;
  // Only the fingerprint decides. What the app knows about the requests says why, as far as it can.
  const problem = isAsLeft(mark, fingerprint)
    ? undefined
    : (whyNotNewest(stored, record, fromRecord(record)) ?? WITHOUT_RULE[mark.kind]);
  return { mark, fingerprint, problem, lastEntryOn: lastEntryOf(record) };
}

/** Upstream begins each line of its history with the day. */
function lastEntryOf({ requests }: UpstreamRecord): string | undefined {
  const days = requests.flatMap(({ log }) => log.map((line) => DAY.exec(line)?.[0] ?? ''));
  const newest = days.reduce((latest, day) => (day > latest ? day : latest), '');
  return newest === '' ? undefined : newest;
}

const DAY = /^\d{4}-\d{2}-\d{2}(?=\s)/;
