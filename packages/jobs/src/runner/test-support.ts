import { AccessService, asAccountId, asJobId, asPersonId } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  Job,
  JobHandler,
  JobHandlers,
  JobHold,
  JobId,
  JobRepository,
  JobResult,
  NewJob,
  PersonId,
  StopSignal,
  Timers,
} from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeTimers,
  RecordingLogger,
} from '@unlisted/testing';
import type { JobLimits } from './job-limits.js';
import { JobRunner } from './job-runner.js';

export const owner = asAccountId('account-owner');
export const helper = asAccountId('account-helper');
export const ann = asPersonId('person-ann');
export const ben = asPersonId('person-ben');
export const cleo = asPersonId('person-cleo');

/** One run of a handler, which goes on until the test ends it. */
export interface HandlerRun {
  readonly job: Job;
  readonly stop: StopSignal;
  readonly confirm: () => Promise<boolean>;
  readonly end: (result?: JobResult) => void;
  readonly fail: (error: unknown) => void;
}

/** Records every run, and whether two of one person were ever going on at the same time. */
export class ControlledHandler implements JobHandler {
  readonly runs: HandlerRun[] = [];
  overlapped = false;
  private readonly busy = new Set<PersonId>();

  async run(job: Job, hold: JobHold): Promise<JobResult> {
    if (this.busy.has(job.personId)) this.overlapped = true;
    this.busy.add(job.personId);
    try {
      return await new Promise<JobResult>((resolve, reject) => {
        const end = (result: JobResult = { outcome: 'done', exitCode: 0 }): void => {
          resolve(result);
        };
        const { stop } = hold;
        this.runs.push({ job, stop, confirm: () => hold.confirm(), end, fail: reject });
      });
    } finally {
      this.busy.delete(job.personId);
    }
  }

  get started(): JobId[] {
    return this.runs.map(({ job }) => job.id);
  }

  of(jobId: string): HandlerRun {
    const run = this.runs.find(({ job }) => job.id === jobId);
    if (run === undefined) throw new Error(`${jobId} has not started`);
    return run;
  }
}

export type Method = keyof JobRepository | keyof AccessRepository;
/** Stands between a process and the database. It can fail, wait, or answer something else. */
export type Interference = <T>(method: Method, call: () => Promise<T>) => Promise<T>;

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** One process of the app. After `crash` nothing it does reaches the database, and its timers stop. */
export class AppProcess {
  readonly runner: JobRunner;
  /** Those of this process: they stand still while it is frozen, and end with it. */
  readonly timers: Timers;
  /** What the database does to this process's calls. */
  interference: Interference = (_method, call) => call();
  private alive = true;
  private frozen = false;
  private thawed: Promise<void> = Promise.resolve();
  private endFreeze: () => void = () => undefined;
  private marks = 0;

  constructor(
    world: World,
    readonly name: string,
    { limits = {}, handlers = {}, handlersOf }: AppOptions,
  ) {
    this.timers = {
      now: () => world.timers.now(),
      after: (milliseconds, callback) => {
        let cancelled = false;
        const callBack = (): void => {
          if (this.isAlive() && !cancelled) callback();
        };
        const cancel = world.timers.after(milliseconds, () => {
          if (this.frozen) void this.thawed.then(() => world.timers.after(1, callBack));
          else callBack();
        });
        return () => {
          cancelled = true;
          cancel();
        };
      },
    };
    const { repository, rights } = this.connect(world);
    this.runner = new JobRunner({
      repository,
      access: new AccessService(rights),
      handlers: handlersOf?.(this) ?? handlers,
      clock: world.clock,
      timers: this.timers,
      ids: { newId: () => `mark-${name}-${String((this.marks += 1))}` },
      logger: world.logger,
      limits,
    });
  }

  crash(): void {
    this.alive = false;
  }

  /**
   * Nothing in the process goes on until `thaw`, as with `docker pause`. What was already sent still
   * arrives, and time passes. Afterwards it hears the answers that came before the timers that are
   * due, which is the harder order: its signs of life have not failed yet.
   */
  freeze(): void {
    this.frozen = true;
    this.thawed = new Promise((resolve) => (this.endFreeze = resolve));
  }

  thaw(): void {
    this.frozen = false;
    this.endFreeze();
  }

  isAlive(): boolean {
    return this.alive;
  }

  private connect(world: World): { repository: JobRepository; rights: AccessRepository } {
    const { repository: database } = world;
    const call = async <T>(method: Method, run: () => Promise<T>): Promise<T> => {
      if (!this.isAlive()) return never();
      const answer = await this.interference(method, run).then(
        (value) => () => value,
        (error: unknown) => () => {
          throw error;
        },
      );
      await this.thawed;
      return this.isAlive() ? answer() : never();
    };
    return {
      repository: {
        add: (job) => call('add', () => database.add(job)),
        find: (person, job) => call('find', () => database.find(person, job)),
        claimNext: (claim) => call('claimNext', () => database.claimNext(claim)),
        tryToSave: (except) => call('tryToSave', () => database.tryToSave(except)),
        listRunning: () => call('listRunning', () => database.listRunning()),
        beat: (start) => call('beat', () => database.beat(start)),
        finish: (start, end) => call('finish', () => database.finish(start, end)),
        failAbandoned: (job, at) => call('failAbandoned', () => database.failAbandoned(job, at)),
      },
      rights: {
        findOwner: (person) => call('findOwner', () => world.rights.findOwner(person)),
        findGrant: (person, account) =>
          call('findGrant', () => world.rights.findGrant(person, account)),
      },
    };
  }
}

export interface AppOptions {
  readonly limits?: Partial<JobLimits>;
  readonly handlers?: JobHandlers;
  /** For handlers that need to know the process they run in. Used in place of `handlers`. */
  readonly handlersOf?: (app: AppProcess) => JobHandlers;
  /** Runs before the runner starts, which looks for a job at once. */
  readonly prepare?: (app: AppProcess) => void;
}

/** One database and one clock, and as many processes of the app as a test starts. */
export class World {
  readonly repository = new FakeJobRepository();
  readonly clock = new FakeClock();
  readonly timers = new FakeTimers();
  readonly logger = new RecordingLogger();
  readonly handler = new ControlledHandler();
  /** Who may manage whom. A test replaces it to take rights away. */
  rights: AccessRepository = everybodyManagedBy(owner);
  private apps = 0;

  startApp(options: AppOptions = {}): AppProcess {
    this.apps += 1;
    const handlers = { prepare: this.handler, act: this.handler };
    const app = new AppProcess(this, `app${String(this.apps)}`, { handlers, ...options });
    options.prepare?.(app);
    app.runner.start();
    return app;
  }

  async queue(jobId: string, personId: PersonId, more: Partial<NewJob> = {}): Promise<void> {
    await this.repository.add({
      id: asJobId(jobId),
      personId,
      kind: 'prepare',
      arguments: {},
      requestedBy: owner,
      createdAt: this.clock.now(),
      ...more,
    });
  }

  async job(jobId: string): Promise<Job | undefined> {
    const found = await Promise.all(
      [ann, ben, cleo].map((person) => this.repository.find(person, asJobId(jobId))),
    );
    return found.find((job) => job !== undefined);
  }

  async state(jobId: string): Promise<Job['state'] | undefined> {
    return (await this.job(jobId))?.state;
  }

  /** Lets time pass, for the timers and the clock. */
  async pass(milliseconds: number): Promise<void> {
    this.clock.advanceMs(milliseconds);
    await this.timers.advance(milliseconds);
  }
}

export function everybodyManagedBy(account: AccountId): FakeAccessRepository {
  return new FakeAccessRepository()
    .addPerson(ann, account)
    .addPerson(ben, account)
    .addPerson(cleo, account);
}
