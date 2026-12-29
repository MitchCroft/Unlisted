import { AccessService, asAccountId, asJobId, asPersonId } from '@unlisted/core';
import type {
  AccessRepository,
  AccountId,
  Job,
  JobHandler,
  JobHandlers,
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
  readonly end: (result?: JobResult) => void;
  readonly fail: (error: unknown) => void;
}

/** Records every run, and whether two of one person were ever going on at the same time. */
export class ControlledHandler implements JobHandler {
  readonly runs: HandlerRun[] = [];
  overlapped = false;
  private readonly busy = new Set<PersonId>();

  async run(job: Job, stop: StopSignal): Promise<JobResult> {
    if (this.busy.has(job.personId)) this.overlapped = true;
    this.busy.add(job.personId);
    try {
      return await new Promise<JobResult>((resolve, reject) => {
        const end = (result: JobResult = { outcome: 'done', exitCode: 0 }): void => {
          resolve(result);
        };
        this.runs.push({ job, stop, end, fail: reject });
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

type Method = keyof JobRepository;
/** Stands between a process and the database. It can fail, wait, or answer something else. */
export type Interference = <T>(method: Method, call: () => Promise<T>) => Promise<T>;

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** One process of the app. After `crash` nothing it does reaches the database, and its timers stop. */
export class AppProcess {
  readonly runner: JobRunner;
  /** What the database does to this process's calls. */
  interference: Interference = (_method, call) => call();
  private alive = true;

  constructor(world: World, limits: Partial<JobLimits>, handlers: JobHandlers) {
    const timers: Timers = {
      after: (milliseconds, callback) =>
        world.timers.after(milliseconds, () => {
          if (this.alive) callback();
        }),
    };
    this.runner = new JobRunner({
      repository: this.connect(world.repository),
      access: new AccessService(world.accessRepository),
      handlers,
      clock: world.clock,
      timers,
      logger: world.logger,
      limits,
    });
  }

  crash(): void {
    this.alive = false;
  }

  private isAlive(): boolean {
    return this.alive;
  }

  private connect(database: JobRepository): JobRepository {
    const call = async <T>(method: Method, run: () => Promise<T>): Promise<T> => {
      if (!this.isAlive()) return never();
      const answer = await this.interference(method, run).then(
        (value) => () => value,
        (error: unknown) => () => {
          throw error;
        },
      );
      return this.isAlive() ? answer() : never();
    };
    return {
      add: (job) => call('add', () => database.add(job)),
      find: (person, job) => call('find', () => database.find(person, job)),
      claimNext: (at) => call('claimNext', () => database.claimNext(at)),
      listRunning: () => call('listRunning', () => database.listRunning()),
      beat: (job) => call('beat', () => database.beat(job)),
      finish: (job, end) => call('finish', () => database.finish(job, end)),
      failAbandoned: (job, at) => call('failAbandoned', () => database.failAbandoned(job, at)),
    };
  }
}

export interface AppOptions {
  readonly limits?: Partial<JobLimits>;
  readonly handlers?: JobHandlers;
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
  readonly accessRepository: AccessRepository = {
    findOwner: (person) => this.rights.findOwner(person),
    findGrant: (person, account) => this.rights.findGrant(person, account),
  };

  startApp({
    limits = {},
    handlers = { prepare: this.handler, act: this.handler },
    prepare = () => undefined,
  }: AppOptions = {}): AppProcess {
    const app = new AppProcess(this, limits, handlers);
    prepare(app);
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
