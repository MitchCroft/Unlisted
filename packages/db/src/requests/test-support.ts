import { randomUUID } from 'node:crypto';
import {
  AccessService,
  RecordCheck,
  RequestReadModel,
  RunRecords,
  asRequestRef,
  type AccountId,
  type PersonId,
  type RequestRepository,
  type UpstreamRecord,
  type UpstreamRequest,
} from '@unlisted/core';
import {
  FakeClock,
  RecordingLogger,
  asUpstream,
  nobodyIsTold,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
// By path, not by name: this package does not depend on these two, only these tests do.
import { JobRunner, NodeTimers, type JobLimits } from '../../../jobs/src/index.js';
import { readUpstreamRecord } from '../../../upstream-adapter/src/state/index.js';
import { createJobRepository } from '../jobs/index.js';
import { stateOf, waitingJob } from '../jobs/test-support.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { createOpenJobs } from '../open-jobs/index.js';
import { createFolderDetails } from '../people/index.js';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  START,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';
import { createRequestRepository } from './index.js';

/** Helpers for the tests of stored requests. All data is synthetic. */

/** The databases that every test here runs on. Call it at the top level of a file. */
export function testDatabases(): readonly (readonly [string, () => Promise<SqliteAppDatabase>])[] {
  const emptyPostgres = sharedPostgres();
  const openTestPostgres = async (): Promise<AppDatabase> =>
    preparePostgres(connectPglite(await emptyPostgres()), APP);
  return [
    ['SQLite', openTestSqlite],
    // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
    ['Postgres', openTestPostgres as unknown as typeof openTestSqlite],
  ];
}

/** Adds these people, each with the account that owns them. */
export async function seedPeople(
  database: AppDatabase,
  people: readonly (readonly [PersonId, AccountId])[],
): Promise<void> {
  const { db, schema } = database as SqliteAppDatabase;
  const owners = [...new Set(people.map(([, owner]) => owner))];
  await db.insert(schema.account).values(seedAccounts(owners));
  await db.insert(schema.person).values(people.map(([id, owner]) => seedPerson(id, owner)));
}

const NOTHING: UpstreamRecord = {
  fingerprint: undefined,
  requests: [],
  waiting: [],
  mailRead: [],
};

/** Reads the record in this folder as the gateway does. */
export async function readFolder(home: string): Promise<UpstreamRecord> {
  return (await readUpstreamRecord(home)) ?? NOTHING;
}

export interface GuardedJobs {
  readonly folders: Map<PersonId, UpstreamRecord>;
  /** What upstream leaves in the folder in each of the next jobs. After that it changes nothing. */
  readonly next: UpstreamRecord[];
  readonly repository: RequestRepository;
  readonly readModel: RequestReadModel;
  readonly check: RecordCheck;
  readonly logger: RecordingLogger;
  readonly start: () => JobRunner;
  readonly add: (id: string, person: PersonId) => Promise<void>;
  readonly stateOf: (id: string, person: PersonId) => Promise<string | undefined>;
}

/**
 * Guarded jobs on this database, for people whose folders are in memory. Each calls upstream once and then
 * `afterUpstream`.
 */
export function guardedJobs(
  database: AppDatabase,
  limits: Partial<JobLimits>,
  afterUpstream: (person: PersonId) => unknown = () => undefined,
): GuardedJobs {
  const [folders, next] = [new Map<PersonId, UpstreamRecord>(), [] as UpstreamRecord[]];
  const gateway = {
    readRecord: (person: PersonId) => Promise.resolve(folders.get(person) ?? NOTHING),
  };
  const [repository, queue] = [createRequestRepository(database), createJobRepository(database)];
  const [runs, logger] = [new RunRecords(), new RecordingLogger()];
  const clock = new FakeClock(START);
  const readModel = new RequestReadModel({
    jobs: noJobsKnown,
    sendings: nothingInDoubt,
    gateway,
    repository,
    clock,
    logger,
  });
  const jobs = createOpenJobs(database);
  const folderDetails = createFolderDetails(database);
  const parts = {
    ...{ gateway, repository, readModel, jobs, runs, folderDetails, logger },
    ...{ holds: nobodyIsTold, clock, ids: { newId: randomUUID } },
  };
  const check = new RecordCheck(parts);
  const { handlers, repository: guarded } = check.guard(
    {
      prepare: {
        run: async ({ personId }) => {
          await asUpstream(
            runs,
            personId,
            () => gateway.readRecord(personId),
            () => {
              const left = next.shift();
              if (left !== undefined) folders.set(personId, left);
            },
          );
          await afterUpstream(personId);
          return { outcome: 'done' };
        },
      },
    },
    queue,
  );
  return {
    folders,
    next,
    repository,
    readModel,
    check,
    logger,
    start: () => {
      const runner = new JobRunner({
        handlers,
        repository: guarded,
        access: new AccessService(database.accessRepository),
        events: { raise: () => Promise.resolve() },
        clock,
        timers: new NodeTimers(),
        ids: { newId: randomUUID },
        logger,
        limits,
      });
      runner.start();
      return runner;
    },
    add: (id, person) => queue.add(waitingJob(id, person)),
    stateOf: (id, person) => stateOf(queue, person, id),
  };
}

/**
 * A record with these requests and the same text in all that is free text. The letter of the first one
 * went, unless all are drafts, and the others wait.
 */
export function recordOf(
  refs: readonly string[],
  text = 'Please delete my data.',
  first: 'sent' | 'draft' = 'sent',
): UpstreamRecord {
  const requests = refs.map((ref, index): UpstreamRequest => {
    const isSent = first === 'sent' && index === 0;
    return {
      ref: asRequestRef(ref),
      brokerKey: `broker-${ref}`,
      brokerName: text,
      ownPhoneCompany: false,
      state: isSent ? 'sent' : 'draft',
      via: 'email',
      answer: 'not_sent',
      reminder: 'none',
      ...(isSent ? { sentAt: new Date(0), sentLetter: { subject: text, text } } : {}),
      log: ['Letter written.', text],
      sendRefused: false,
    };
  });
  const waiting = requests
    .filter(({ state }) => state === 'draft')
    .map(({ ref, brokerName }) => ({
      ref,
      kind: 'first-letter' as const,
      brokerName,
      to: 'privacy@broker.example.org',
      subject: text,
      text,
      byHandOnly: false,
    }));
  return { fingerprint: 'fingerprint-1', requests, waiting, mailRead: [] };
}
