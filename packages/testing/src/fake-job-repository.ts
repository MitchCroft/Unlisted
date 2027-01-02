import { asJobFailure, checkJobArguments } from '@unlisted/core';
import type {
  AccountId,
  Job,
  JobClaim,
  JobEnd,
  JobFailure,
  JobId,
  JobKind,
  JobRepository,
  JobStart,
  NewJob,
  OpenJobs,
  PersonId,
  RunningJob,
  UntoldJob,
} from '@unlisted/core';

interface Entry {
  job: Job;
  /** Set when the job is queued, and again when it starts. */
  sequence: number;
  /** Of the latest start. */
  mark: string;
  beat: number;
  /** Somebody was told that it failed. */
  toldAt: Date | undefined;
}

/**
 * A job queue in memory, for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/jobs`), but does not check that the person or account exists. Several runners can
 * share one, as processes share a database.
 */
export class FakeJobRepository implements JobRepository, OpenJobs {
  private entries = new Map<JobId, Entry>();
  private lastSequence = 0;

  /** The database deletes the jobs of a deleted person. */
  removePerson(personId: PersonId): void {
    for (const { job } of this.entries.values()) {
      if (job.personId === personId) this.entries.delete(job.id);
    }
  }

  /** The database forgets a deleted account wherever it is named. */
  removeAccount(accountId: AccountId): void {
    for (const entry of this.entries.values()) {
      if (entry.job.requestedBy === accountId) {
        entry.job = { ...entry.job, requestedBy: undefined };
      }
    }
  }

  /**
   * Remembers everything as it is now. The function it returns brings that back, as when a database
   * loses the changes that it confirmed since: after a failover to a copy that was behind, or a crash
   * of a server that does not wait for its disk.
   */
  remember(): () => void {
    const saved = structuredClone(this.entries);
    return () => {
      this.entries = structuredClone(saved);
    };
  }

  // Async, so that a refused argument is a rejection as with the real ones.
  async add(job: NewJob): Promise<void> {
    checkJobArguments(job.arguments);
    if (this.entries.has(job.id)) throw new Error('This id is already taken');
    const waiting: Job = {
      ...structuredClone(job),
      state: 'queued',
      startedAt: undefined,
      finishedAt: undefined,
      exitCode: undefined,
      failure: undefined,
    };
    const sequence = this.nextSequence();
    this.entries.set(job.id, { job: waiting, sequence, mark: '', beat: 0, toldAt: undefined });
    await Promise.resolve();
  }

  find(personId: PersonId, jobId: JobId): Promise<Job | undefined> {
    const job = this.entries.get(jobId)?.job;
    return Promise.resolve(job?.personId === personId ? structuredClone(job) : undefined);
  }

  hasOpenJobs(personId: PersonId, kind?: JobKind): Promise<boolean> {
    return Promise.resolve(
      this.entriesOf(personId).some(
        ({ job }) =>
          (job.state === 'queued' || job.state === 'running') &&
          (kind === undefined || job.kind === kind),
      ),
    );
  }

  listNewest(personId: PersonId, atMost: number): Promise<readonly Job[]> {
    const time = ({ job }: Entry): number => job.createdAt.getTime();
    return Promise.resolve(
      this.entriesOf(personId)
        .sort((a, b) => time(b) - time(a) || b.sequence - a.sequence)
        .slice(0, atMost)
        .map(({ job }) => structuredClone(job)),
    );
  }

  /** All of this kind, in the order in which they began. */
  listInTurn(personId: PersonId, kind: JobKind): Promise<readonly Job[]> {
    return Promise.resolve(
      this.entriesOf(personId)
        .filter(({ job }) => job.kind === kind)
        .sort((a, b) => a.sequence - b.sequence)
        .map(({ job }) => structuredClone(job)),
    );
  }

  claimNext({ mark, startedAt, except }: JobClaim): Promise<Job | undefined> {
    const next = this.nextInTurn(except);
    if (next === undefined) return Promise.resolve(undefined);
    next.job = { ...next.job, state: 'running', startedAt };
    next.sequence = this.nextSequence();
    next.mark = mark;
    next.beat = 0;
    return Promise.resolve(structuredClone(next.job));
  }

  tryToSave(except: readonly PersonId[]): Promise<boolean> {
    return Promise.resolve(this.nextInTurn(except) !== undefined);
  }

  listRunning(): Promise<readonly RunningJob[]> {
    return Promise.resolve(
      [...this.entries.values()]
        .filter(({ job }) => job.state === 'running')
        .map(({ job, mark, beat }) => ({ id: job.id, mark, beat })),
    );
  }

  beat(start: JobStart): Promise<boolean> {
    const entry = this.running(start);
    if (entry !== undefined) entry.beat += 1;
    return Promise.resolve(entry !== undefined);
  }

  finish(start: JobStart, end: JobEnd): Promise<boolean> {
    const entry = this.running(start);
    const failure = end.state === 'failed' ? asJobFailure(end.failure) : undefined;
    if (entry !== undefined) entry.job = { ...entry.job, ...end, failure };
    return Promise.resolve(entry !== undefined);
  }

  failAbandoned(job: RunningJob, finishedAt: Date, failure: JobFailure): Promise<boolean> {
    if (this.running(job)?.beat !== job.beat) return Promise.resolve(false);
    return this.finish(job, { state: 'failed', exitCode: undefined, finishedAt, failure });
  }

  listUntold(): Promise<readonly UntoldJob[]> {
    const endOf = ({ finishedAt }: Job): number => finishedAt?.getTime() ?? 0;
    return Promise.resolve(
      [...this.entries.values()]
        .filter(({ toldAt }) => toldAt === undefined)
        .map(({ job }) => job)
        .sort((a, b) => endOf(a) - endOf(b))
        .flatMap(({ id, personId, failure, origin }) =>
          failure === undefined
            ? []
            : [{ id, personId, failure, ...(origin === undefined ? {} : { origin }) }],
        ),
    );
  }

  lastTold(personId: PersonId, failure: JobFailure, now: Date): Promise<Date | undefined> {
    const times = this.entriesOf(personId)
      .filter(({ job }) => job.origin === 'schedule' && job.failure === failure)
      .flatMap(({ toldAt }) => (toldAt === undefined || toldAt > now ? [] : [toldAt]));
    return Promise.resolve(times.sort((a, b) => b.getTime() - a.getTime())[0]);
  }

  /** What the database refuses: a second job of the schedule that waits or runs, whoever it is for. */
  hasOpenOfSchedule(): boolean {
    return [...this.entries.values()].some(
      ({ job: { origin, state } }) =>
        origin === 'schedule' && (state === 'queued' || state === 'running'),
    );
  }

  markTold(jobId: JobId, at: Date): Promise<void> {
    const entry = this.entries.get(jobId);
    if (entry !== undefined) entry.toldAt ??= at;
    return Promise.resolve();
  }

  private running({ id, mark }: JobStart): Entry | undefined {
    const entry = this.entries.get(id);
    return entry?.job.state === 'running' && entry.mark === mark ? entry : undefined;
  }

  private nextInTurn(except: readonly PersonId[]): Entry | undefined {
    const [next] = [...this.entries.values()]
      .filter(({ job }) => job.state === 'queued' && !except.includes(job.personId))
      .filter((entry) => this.isFirstOfPerson(entry))
      .sort((a, b) => this.lastTurn(a) - this.lastTurn(b) || a.sequence - b.sequence);
    return next;
  }

  private nextSequence(): number {
    this.lastSequence += 1;
    return this.lastSequence;
  }

  /** Whether nothing of the person runs, or waits in front of this one. */
  private isFirstOfPerson({ job, sequence }: Entry): boolean {
    return !this.entriesOf(job.personId).some(
      (other) =>
        other.job.state === 'running' ||
        (other.job.state === 'queued' && other.sequence < sequence),
    );
  }

  /** The number of the person's latest start. 0 for a person who has had no job yet. */
  private lastTurn({ job }: Entry): number {
    return Math.max(
      0,
      ...this.entriesOf(job.personId)
        .filter((entry) => entry.job.state !== 'queued')
        .map((entry) => entry.sequence),
    );
  }

  private entriesOf(personId: PersonId): Entry[] {
    return [...this.entries.values()].filter(({ job }) => job.personId === personId);
  }
}
