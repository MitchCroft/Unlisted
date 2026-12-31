import { randomUUID } from 'node:crypto';
import { AccessService, Events, asAccountId, asJobId, asPersonId } from '@unlisted/core';
import type {
  EventsParts,
  JobClaim,
  JobHandler,
  JobId,
  JobRepository,
  NewJob,
  PersonId,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
// By path, not by name: this package does not depend on the other one, only these tests do.
import {
  JobRunner,
  NodeTimers,
  type JobLimits,
  type JobRunnerParts,
} from '../../../jobs/src/index.js';
import { createEventRepository } from '../notifications/index.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { APP, START, seedAccounts, seedPerson } from '../test-support.js';
import { createJobRepository } from './index.js';

/** Helpers for the tests of a queue that several runners share. All data is synthetic. */

export const owner = asAccountId('account-owner');
export const people = [1, 2, 3, 4].map((number) =>
  // Ids of the app, because the audit trail takes no others.
  asPersonId(`0c6d3b1e-5f0a-4b7e-9d53-00000000000${String(number)}`),
);
export const [ann = asPersonId(''), ben = asPersonId('')] = people;

export async function seedPeople(database: AppDatabase): Promise<void> {
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  const { db, schema } = database as SqliteAppDatabase;
  await db.insert(schema.account).values(seedAccounts([owner]));
  await db.insert(schema.person).values(people.map((id) => seedPerson(id, owner)));
}

export const waitingJob = (id: string, personId: PersonId): NewJob => ({
  id: asJobId(id),
  personId,
  kind: 'prepare',
  arguments: {},
  requestedBy: owner,
  createdAt: START,
});

export const claimAs = (mark: string): JobClaim => ({ mark, startedAt: START, except: [] });

/** The real events on this database. Nothing goes outside the app, unless a test wants to see it. */
export const eventsOf = (
  database: AppDatabase,
  logger = new RecordingLogger(),
  outside: EventsParts['outside'] = { send: () => undefined },
): Events =>
  new Events({
    repository: createEventRepository(database),
    access: new AccessService(database.accessRepository),
    outside,
    clock: APP.clock,
    ids: { newId: randomUUID },
    logger,
  });

export function runnerOn(
  database: AppDatabase,
  handler: JobHandler,
  limits: Partial<JobLimits>,
  logger = new RecordingLogger(),
  inPlaceOf: Partial<Pick<JobRunnerParts, 'repository' | 'timers' | 'events'>> = {},
): JobRunner {
  return new JobRunner({
    repository: createJobRepository(database),
    access: new AccessService(database.accessRepository),
    handlers: { prepare: handler },
    events: eventsOf(database, logger),
    clock: APP.clock,
    timers: new NodeTimers(),
    ids: { newId: randomUUID },
    logger,
    limits,
    ...inPlaceOf,
  });
}

export async function stateOf(
  repository: JobRepository,
  personId: PersonId,
  jobId: string,
): Promise<string | undefined> {
  return (await repository.find(personId, asJobId(jobId)))?.state;
}

export interface Observed {
  /** How often a job of a person started while another one of that person was going on. */
  overlaps: number;
  /** The most people whose jobs were going on at the same time. */
  atOnce: number;
  /** Every start of a job, in order. */
  readonly starts: JobId[];
  readonly states: Set<string | undefined>;
}

/**
 * Queues several jobs for each person, some of them while others run, and lets one runner on each of
 * the given connections work on them until all have ended.
 */
export async function runTogether(
  databases: readonly AppDatabase[],
  jobsPerPerson: number,
): Promise<Observed> {
  const busy = new Map<PersonId, number>();
  const seen: Observed = { overlaps: 0, atOnce: 0, starts: [], states: new Set() };
  const handler: JobHandler = {
    run: async ({ id, personId }) => {
      const others = busy.get(personId) ?? 0;
      if (others > 0) seen.overlaps += 1;
      busy.set(personId, others + 1);
      seen.starts.push(id);
      seen.atOnce = Math.max(seen.atOnce, [...busy.values()].filter((count) => count > 0).length);
      await new Promise((resolve) => setTimeout(resolve, seen.starts.length % 4));
      busy.set(personId, (busy.get(personId) ?? 1) - 1);
      return { outcome: 'done' };
    },
  };
  const [first] = databases;
  if (first === undefined) throw new Error('no database');
  const repository = createJobRepository(first);
  const jobs = Array.from({ length: jobsPerPerson }, (_, round) =>
    people.map((person) => waitingJob(`${person}-${String(round)}`, person)),
  ).flat();
  const half = jobs.length / 2;
  for (const job of jobs.slice(0, half)) await repository.add(job);

  const runners = databases.map((database) =>
    runnerOn(database, handler, { jobsAtOnce: 3, pollEveryMs: 2 }),
  );
  for (const runner of runners) runner.start();
  for (const job of jobs.slice(half)) await repository.add(job);

  while (seen.starts.length < jobs.length || [...busy.values()].some((count) => count > 0)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  for (const runner of runners) await runner.stop();
  for (const { personId, id } of jobs) seen.states.add(await stateOf(repository, personId, id));
  return seen;
}

/** Whether each person's jobs started in the order they were queued, and each only once. */
export function inOrder({ starts }: Observed, jobsPerPerson: number): boolean {
  return people.every((person) => {
    const own = starts.filter((id) => id.startsWith(person));
    const expected = Array.from({ length: jobsPerPerson }, (_, i) => `${person}-${String(i)}`);
    return own.join() === expected.join();
  });
}
