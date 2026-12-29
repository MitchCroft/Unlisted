import type {
  AccountId,
  Job,
  JobEnd,
  JobId,
  JobRepository,
  NewJob,
  PersonId,
  RunningJob,
} from '@unlisted/core';

interface Entry {
  job: Job;
  /** Set when the job is queued, and again when it starts. */
  sequence: number;
  beat: number;
}

/**
 * A job queue in memory, for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/jobs`), but does not check that the person or account exists. Several runners can
 * share one, as processes share a database.
 */
export class FakeJobRepository implements JobRepository {
  private readonly entries = new Map<JobId, Entry>();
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

  add(job: NewJob): Promise<void> {
    if (this.entries.has(job.id)) return Promise.reject(new Error('This id is already taken'));
    const waiting: Job = {
      ...structuredClone(job),
      state: 'queued',
      startedAt: undefined,
      finishedAt: undefined,
      exitCode: undefined,
    };
    this.entries.set(job.id, { job: waiting, sequence: this.nextSequence(), beat: 0 });
    return Promise.resolve();
  }

  find(personId: PersonId, jobId: JobId): Promise<Job | undefined> {
    const job = this.entries.get(jobId)?.job;
    return Promise.resolve(job?.personId === personId ? structuredClone(job) : undefined);
  }

  claimNext(startedAt: Date): Promise<Job | undefined> {
    const [next] = [...this.entries.values()]
      .filter((entry) => entry.job.state === 'queued' && this.isFirstOfPerson(entry))
      .sort((a, b) => this.lastTurn(a) - this.lastTurn(b) || a.sequence - b.sequence);
    if (next === undefined) return Promise.resolve(undefined);
    next.job = { ...next.job, state: 'running', startedAt };
    next.sequence = this.nextSequence();
    return Promise.resolve(structuredClone(next.job));
  }

  listRunning(): Promise<readonly RunningJob[]> {
    return Promise.resolve(
      [...this.entries.values()]
        .filter(({ job }) => job.state === 'running')
        .map(({ job, beat }) => ({ id: job.id, beat })),
    );
  }

  beat(jobId: JobId): Promise<boolean> {
    const entry = this.running(jobId);
    if (entry !== undefined) entry.beat += 1;
    return Promise.resolve(entry !== undefined);
  }

  finish(jobId: JobId, end: JobEnd): Promise<boolean> {
    const entry = this.running(jobId);
    if (entry !== undefined) entry.job = { ...entry.job, ...end };
    return Promise.resolve(entry !== undefined);
  }

  failAbandoned({ id, beat }: RunningJob, finishedAt: Date): Promise<boolean> {
    if (this.running(id)?.beat !== beat) return Promise.resolve(false);
    return this.finish(id, { state: 'failed', exitCode: undefined, finishedAt });
  }

  private running(jobId: JobId): Entry | undefined {
    const entry = this.entries.get(jobId);
    return entry?.job.state === 'running' ? entry : undefined;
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
