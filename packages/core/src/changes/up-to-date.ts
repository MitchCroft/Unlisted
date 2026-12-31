import { describeError } from '../errors/describe-error.js';
import { EventError } from '../events/events.js';
import type { Events, Happened } from '../events/raise-events.js';
import { asJobId, type JobId, type PersonId } from '../ids.js';
import type { JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { MailboxConnections } from '../ports/mailbox-connections.js';
import type { RequestRepository, UntoldNews } from '../ports/request-repository.js';
import type { Timers } from '../ports/timers.js';
import type { ProblemCode } from '../problems/problems.js';
import type { RebuildProblem, RequestReadModel } from '../requests/read-model.js';

export interface UpToDateParts {
  readonly readModel: Pick<RequestReadModel, 'rebuild'>;
  readonly repository: Pick<
    RequestRepository,
    'listBehind' | 'addNews' | 'listNews' | 'removeNews'
  >;
  readonly events: Pick<Events, 'raise'>;
  readonly mailboxes: MailboxConnections;
  readonly ids: IdGenerator;
  readonly timers: Timers;
  readonly logger: Logger;
}

/** What is still to do after a job. */
interface Unfinished {
  readonly job: Pick<Job, 'id' | 'startedAt'>;
  saveFirst: JobResult['saveFirst'];
  happened: readonly Happened[];
}

const PROBLEM_CODE: ProblemCode = 'JOB-07';
const LOOK_EVERY_MS = 15_000;
const STOP_WITHIN_MS = 5_000;
/** With SQLite each one keeps the whole app waiting for some milliseconds. */
const PEOPLE_IN_A_ROUND = 20;
const NEWS_IN_A_ROUND = 100;

/**
 * Keeps the stored list of requests in step with the record, and tells people what changed. `AfterJobs` uses
 * it in each job. What did not work there is done here, by a look at all people every 15 seconds and at each
 * start (docs/architecture/decisions/0026-the-list-and-what-people-are-told.md).
 *
 * What changed is saved in one step with the list, and removed when it was told. So a change is told also
 * when the app ends in between, and `Events` has one message for each person, kind and job, however many
 * processes tell it.
 */
export class UpToDate {
  private readonly unfinished = new Map<PersonId, readonly Unfinished[]>();
  private readonly turns = new Map<PersonId, Promise<unknown>>();
  /** The causes that are in the log since everything last worked. */
  private readonly logged = new Set<string>();
  /** Those for whom the log says that what a job did could not be saved. */
  private readonly notSaved = new Set<PersonId>();
  private readonly peopleInTurn = new InTurn<PersonId>();
  private readonly newsInTurn = new InTurn<string>();
  private isStopping = false;
  private cancel: () => void = () => undefined;
  private round: Promise<void> = Promise.resolve();

  constructor(private readonly parts: UpToDateParts) {}

  /** A job has ended. Its part is done by the next `bringUpToDate` that works. */
  note({ id, personId, startedAt }: Job, result: Partial<JobResult>): void {
    const { saveFirst, happened = [] } = result;
    // Of those that have nothing left to save, only the last one matters: it made the last changes.
    const before = this.leftOf(personId).filter(
      (each) => each.saveFirst !== undefined || each.happened.length > 0,
    );
    const its = { job: { id, startedAt }, saveFirst, happened };
    this.unfinished.set(personId, [...before, its]);
  }

  hasUnfinished(personId: PersonId): boolean {
    return this.unfinished.has(personId);
  }

  /**
   * Reads the record again, and notes what the person has to be told. Gives the reason when the record cannot
   * be used, which is in the log then.
   *
   * Throws what has nothing to do with the record, such as the errors of the database. It can be called
   * again after that. Calls for the same person take turns, so that nothing of a job is saved twice.
   */
  async bringUpToDate(
    personId: PersonId,
    options: { readonly onlyAsLeft?: boolean } = {},
  ): Promise<RebuildProblem | undefined> {
    const before = this.turns.get(personId);
    const its = (async () => {
      await before?.catch(() => undefined);
      return this.readAgain(personId, options.onlyAsLeft ?? false);
    })();
    this.turns.set(personId, its);
    try {
      return await its;
    } finally {
      if (this.turns.get(personId) === its) this.turns.delete(personId);
    }
  }

  private async readAgain(
    personId: PersonId,
    onlyAsLeft: boolean,
  ): Promise<RebuildProblem | undefined> {
    const { ids, readModel } = this.parts;
    const left = this.leftOf(personId);
    for (const each of left) await this.saveWhatJobSaid(personId, each);
    const job = left.at(-1)?.job;
    const rebuilt = await readModel.rebuild(personId, {
      onlyAsLeft,
      tell: {
        // An id of its own when nobody knows the job, so that telling it twice makes one message.
        jobId: job?.id ?? asJobId(ids.newId()),
        ...(job?.startedAt === undefined ? {} : { startedAt: job.startedAt }),
      },
    });
    if (!rebuilt.ok && rebuilt.problem !== 'gone') return rebuilt.problem;
    const rest = this.leftOf(personId).filter((each) => !left.includes(each));
    if (rest.length === 0) this.unfinished.delete(personId);
    else this.unfinished.set(personId, rest);
    return undefined;
  }

  /** Tells what is noted: of one person, or of everybody. Throws only when it cannot look for it. */
  async tellNews(personId?: PersonId): Promise<void> {
    const groups = new Map<string, UntoldNews[]>();
    for (const row of await this.parts.repository.listNews(personId)) {
      // Everything of a job at once: what comes later gives no message outside.
      const name = JSON.stringify([row.personId, row.news?.jobId ?? row.id]);
      groups.set(name, [...(groups.get(name) ?? []), row]);
    }
    const names = this.newsInTurn.order([...groups.keys()], personId === undefined);
    for (const name of names.slice(0, NEWS_IN_A_ROUND)) {
      if (this.isStopping && personId === undefined) return;
      const rows = groups.get(name) ?? [];
      try {
        await this.tell(rows);
        this.newsInTurn.worked(name);
      } catch (error) {
        // It may be about this one alone, so the others are told all the same.
        this.newsInTurn.wentWrong(name);
        this.report(
          'A person could not be told yet what happened. Trying again',
          error,
          rows[0]?.personId,
        );
      }
    }
  }

  /** Looks for what is still to do, now and every 15 seconds until `stop`. */
  start(): void {
    this.lookAfter(0);
  }

  /** Waits for the look that goes on, for 5 seconds at most. What it leaves is done after the next start. */
  async stop(): Promise<void> {
    this.isStopping = true;
    this.cancel();
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<void>((resolve) => {
      cancel = this.parts.timers.after(STOP_WITHIN_MS, resolve);
    });
    await Promise.race([this.round, timeUp]);
    cancel();
  }

  /** Each cause is in the log once, until everything has worked again. */
  report(what: string, error: unknown, personId?: PersonId): void {
    const cause = describeError(error);
    const entry = JSON.stringify([what, cause]);
    if (this.logged.has(entry)) return;
    this.logged.add(entry);
    this.parts.logger.warn(what, {
      ...(personId === undefined ? {} : { personId }),
      problemCode: PROBLEM_CODE,
      ...cause,
    });
  }

  private lookAfter(milliseconds: number): void {
    this.cancel = this.parts.timers.after(milliseconds, () => {
      this.round = this.look().then(() => {
        if (!this.isStopping) this.lookAfter(LOOK_EVERY_MS);
      });
    });
  }

  /** Never fails. */
  private async look(): Promise<void> {
    const { repository } = this.parts;
    try {
      const behind = [...new Set([...this.unfinished.keys(), ...(await repository.listBehind())])];
      for (const personId of this.peopleInTurn.order(behind).slice(0, PEOPLE_IN_A_ROUND)) {
        if (this.isStopping) return;
        await this.lookAt(personId);
      }
      await this.tellNews();
      if (this.peopleInTurn.allWorked && this.newsInTurn.allWorked) this.logged.clear();
    } catch (error) {
      this.report(
        'The app could not look for changes of which nobody was told yet. Trying again',
        error,
      );
    }
  }

  private async lookAt(personId: PersonId): Promise<void> {
    try {
      const problem = await this.bringUpToDate(personId, { onlyAsLeft: true });
      // The job that is at work does the rest.
      if (problem === undefined || problem === 'at-work') this.peopleInTurn.worked(personId);
      else this.peopleInTurn.wentWrong(personId);
    } catch (error) {
      this.peopleInTurn.wentWrong(personId);
      this.report(NOT_UP_TO_DATE, error, personId);
    }
  }

  /** Once for each person: this holds up all their jobs, for as long as the app runs. */
  private reportNotSaved(personId: PersonId, jobId: JobId, error: unknown): void {
    if (this.notSaved.has(personId)) return;
    this.notSaved.add(personId);
    this.parts.logger.error(
      'What a job did could not be saved, such as the letters that it sent. No other job of this person ' +
        'starts before that. Trying again',
      { personId, jobId, problemCode: PROBLEM_CODE, ...describeError(error) },
    );
  }

  private leftOf(personId: PersonId): readonly Unfinished[] {
    return this.unfinished.get(personId) ?? [];
  }

  private async saveWhatJobSaid(personId: PersonId, left: Unfinished): Promise<void> {
    const { logger, repository } = this.parts;
    try {
      await left.saveFirst?.();
    } catch (error) {
      this.reportNotSaved(personId, left.job.id, error);
      throw error;
    }
    left.saveFirst = undefined;
    this.notSaved.delete(personId);
    if (left.happened.length === 0) return;
    const { id: jobId, startedAt } = left.job;
    const { happened } = left;
    try {
      await repository.addNews(personId, {
        jobId,
        ...(startedAt === undefined ? {} : { startedAt }),
        happened,
      });
    } catch (error) {
      if (!(error instanceof EventError)) throw error;
      // A mistake in the app. Nothing of it was saved, and trying again does not help.
      logger.error(
        'A job wanted to tell something that no message may hold. Nobody is told of it',
        {
          personId,
          jobId,
          ...describeError(error),
        },
      );
    }
    left.happened = [];
  }

  /** `rows` are of one person and one job. */
  private async tell(rows: readonly UntoldNews[]): Promise<void> {
    const { events, logger, mailboxes, repository } = this.parts;
    for (const { personId, news } of rows) {
      if (news === undefined) {
        logger.error(
          'What a person has to be told is damaged in the database, so nobody is told of it. Their list ' +
            'of requests has it all the same',
          { personId, column: 'untold_news', problemCode: PROBLEM_CODE },
        );
      }
    }
    const [first] = rows.flatMap(({ personId, news }) => (news ? [{ personId, ...news }] : []));
    if (first !== undefined) {
      const { personId, jobId, startedAt } = first;
      const happened = rows.flatMap(({ news }) => news?.happened ?? []);
      await events.raise(personId, jobId, happened);
      if (happened.some(({ kind }) => kind === 'credentials_failed')) {
        await mailboxes.needsNewConnection(personId, startedAt);
      }
    }
    await repository.removeNews(rows.map(({ id }) => id));
  }
}

export const NOT_UP_TO_DATE =
  'What the app shows of the requests of a person is not up to date yet. Trying again';

/** Those for whom it did not work come last, so that they never keep the others from their turn. */
class InTurn<Id> {
  /** The one tried longest ago in front. */
  private readonly wrong = new Set<Id>();

  /** `isAll` when `ids` are all that there are. Then the others are not wrong any more. */
  order(ids: readonly Id[], isAll = true): readonly Id[] {
    const there = new Set(ids);
    if (isAll) for (const id of this.wrong) if (!there.has(id)) this.wrong.delete(id);
    return [
      ...ids.filter((id) => !this.wrong.has(id)),
      ...[...this.wrong].filter((id) => there.has(id)),
    ];
  }

  get allWorked(): boolean {
    return this.wrong.size === 0;
  }

  worked(id: Id): void {
    this.wrong.delete(id);
  }

  wentWrong(id: Id): void {
    this.wrong.delete(id);
    this.wrong.add(id);
  }
}
