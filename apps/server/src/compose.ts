import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  AccessService,
  AfterJobs,
  Events,
  MailServerCheck,
  NO_MAIL_SERVER_ALLOWED,
  NewPersonFolders,
  RecordCheck,
  ReplyKeeper,
  RequestReadModel,
  RunRecords,
  UpToDate,
  type AccessRepository,
  type AllowedMailServers,
  type Clock,
  type EventRepository,
  type FolderDetails,
  type IdGenerator,
  type JobRepository,
  type KnownPeople,
  type Logger,
  type MailboxConnections,
  type NameLookup,
  type OpenJobs,
  type PersonFolders,
  type PersonRepository,
  type ReplyRepository,
  type RequestRepository,
  type SecretBox,
  type Timers,
  type UpstreamRuns,
} from '@unlisted/core';
import {
  createEventRepository,
  createFolderDetails,
  createJobRepository,
  createKnownPeople,
  createOpenJobs,
  createPersonRepository,
  createReplyRepository,
  createRequestRepository,
  databasePort,
  openDatabase,
  type DatabaseOptions,
} from '@unlisted/db';
import { DiskPersonFolders, JobQueue, JobRunner, NodeTimers } from '@unlisted/jobs';
import {
  checkSandbox,
  PackageFolderVersionReader,
  SubprocessMailCheck,
  SubprocessUpstreamGateway,
  UpstreamMcpClient,
  upstreamMcpCommand,
  VersionCheckedGateway,
  type SandboxedUpstream,
} from '@unlisted/upstream-adapter';
import { AesGcmSecretBox } from './infrastructure/aes-gcm-secret-box.js';
import { SystemNameLookup } from './infrastructure/system-name-lookup.js';
import type { AppConfig, JobSettings } from './config.js';
import { nobodySignedIn, type ActorSource } from './http/access/access-gate.js';
import { findJobLimits, type JobLimits } from './job-isolation/find-job-limits.js';
import { isKeyOpen } from './job-isolation/is-key-open.js';
import type { WebApp } from './web/read-web-app.js';
import { createJobHandlers } from './worker/job-handlers.js';
import { JobStarts } from './worker/job-starts.js';
import { Worker } from './worker/worker.js';
import { onlyWriting, type WritingGateway } from './worker/writing-gateway.js';

/** Everything the application needs, built once. Services receive these through constructors. */
export interface Container {
  readonly config: AppConfig;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly secretBox: SecretBox;
  readonly access: AccessService;
  /** Goes before everything that connects to a mail server that somebody typed in. */
  readonly mailServers: MailServerCheck;
  readonly actorSource: ActorSource;
  /** The only way for a request to have something done by upstream. */
  readonly jobStarts: JobStarts;
  /** Undefined when it was not built. */
  readonly webApp: WebApp | undefined;
}

/**
 * The ports the composition root cannot build on its own. Production wiring in main.ts supplies
 * real ones. Tests supply fakes, so nothing else in the app ever chooses an implementation.
 */
export interface Adapters {
  readonly clock: Clock;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly accessRepository: AccessRepository;
  readonly jobRepository: JobRepository;
  /** Optional: defaults to AES-256-GCM with the configured master key. */
  readonly secretBox?: SecretBox;
  /** Optional: defaults to the timers of Node. */
  readonly timers?: Timers;
  /** Optional: defaults to asking the system. */
  readonly names?: NameLookup;
  /** Optional: which mail servers an admin allowed. Defaults to none until there is a list (#460). */
  readonly allowedMailServers?: AllowedMailServers;
  /** Optional: who a request comes from. Defaults to nobody until sessions exist. */
  readonly actorSource?: ActorSource;
  /** Optional: the built web app. Without it the server has no pages. */
  readonly webApp?: WebApp | undefined;
}

/**
 * The composition root: the only place that chooses concrete implementations (manual constructor
 * injection, no container library or decorators). See docs/architecture/dependency-injection.md.
 */
export function compose(config: AppConfig, adapters: Adapters): Container {
  const { clock, ids, jobRepository, logger, timers = new NodeTimers() } = adapters;
  const access = new AccessService(adapters.accessRepository);
  return {
    config,
    clock,
    logger,
    ids,
    secretBox: adapters.secretBox ?? new AesGcmSecretBox(config.masterKey),
    access,
    mailServers: new MailServerCheck({
      names: adapters.names ?? new SystemNameLookup(),
      allowed: adapters.allowedMailServers ?? NO_MAIL_SERVER_ALLOWED,
      timers,
      logger,
    }),
    actorSource: adapters.actorSource ?? nobodySignedIn,
    jobStarts: new JobStarts(new JobQueue(jobRepository, access, clock, ids), access, timers),
    webApp: adapters.webApp,
  };
}

/** What the server keeps in its database. */
export interface Repositories {
  readonly accessRepository: AccessRepository;
  readonly people: PersonRepository;
  readonly knownPeople: KnownPeople;
  readonly folderDetails: FolderDetails;
  readonly jobRepository: JobRepository;
  readonly openJobs: OpenJobs;
  readonly requests: RequestRepository;
  readonly replies: ReplyRepository;
  readonly events: EventRepository;
}

export interface OpenRepositories extends Repositories {
  readonly close: () => Promise<void>;
}

export async function openRepositories(options: DatabaseOptions): Promise<OpenRepositories> {
  const database = await openDatabase(options);
  return {
    accessRepository: database.accessRepository,
    people: createPersonRepository(database),
    knownPeople: createKnownPeople(database, options.clock),
    folderDetails: createFolderDetails(database),
    jobRepository: createJobRepository(database),
    openJobs: createOpenJobs(database),
    requests: createRequestRepository(database),
    replies: createReplyRepository(database),
    events: createEventRepository(database),
    close: () => database.close(),
  };
}

/** What a gateway of upstream needs from the rest of the app. */
export interface GatewayNeeds {
  readonly folders: PersonFolders;
  readonly people: PersonRepository;
  /** The same ones as for the check of the records. With others, upstream is not called. */
  readonly runs: UpstreamRuns;
  /** `Container.mailServers`. */
  readonly mailServers: MailServerCheck;
  readonly logger: Logger;
  readonly timers: Timers;
}

/** What the jobs need besides the database. Tests supply fakes. */
export interface JobAdapters {
  readonly createFolders: (people: KnownPeople) => PersonFolders;
  readonly createGateway: (needs: GatewayNeeds) => WritingGateway;
}

/** The folders on the disk, and upstream in its sandbox. */
export function jobAdaptersFor(config: AppConfig): JobAdapters {
  return {
    createFolders: (people) =>
      new DiskPersonFolders({ dataRoot: config.dataRoot, people, userId: process.geteuid?.() }),
    createGateway: ({ folders, logger, mailServers, people, runs, timers }) => {
      const { inheritedByJobs: inherited, mailCertificates } = config;
      const upstream: SandboxedUpstream = {
        python: config.jobPython,
        packageFolder: config.upstreamFolder,
        ownPorts: ownPorts(config),
        acceptWeaker: config.jobIsolation === 'weaker',
      };
      const gateway = new SubprocessUpstreamGateway({
        folders,
        client: new UpstreamMcpClient({ command: upstreamMcpCommand(upstream), logger }),
        inherited,
        runs,
        logger,
        mailCertificates,
        mailServers,
        mailCheck: new SubprocessMailCheck({
          upstream,
          inherited,
          certificates: mailCertificates,
          temporaryFolder: resolve(tmpdir()),
          mailServers,
        }),
        people,
        timers,
      });
      // The version that was checked is the one that runs, because both look into the same folder.
      const installed = new PackageFolderVersionReader(upstream.packageFolder);
      return onlyWriting(new VersionCheckedGateway(gateway, installed));
    },
  };
}

/** A job may connect to none of them. */
function ownPorts({ databaseUrl, port }: AppConfig): readonly number[] {
  const ofDatabase = databasePort(databaseUrl);
  return ofDatabase === undefined ? [port] : [port, ofDatabase];
}

export interface WorkerNeeds extends JobAdapters {
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  /** `access` and `mailServers` are the ones of the `Container`. */
  readonly access: AccessService;
  readonly mailServers: MailServerCheck;
  readonly repositories: Repositories;
}

/**
 * What runs the jobs. There is one of each part for the whole process: `RecordCheck` remembers what is in
 * the log, and it and the gateway have to talk about the same `RunRecords`.
 */
export function composeWorker(needs: WorkerNeeds): Worker {
  const { access, clock, ids, logger, mailServers, repositories, timers } = needs;
  const { folderDetails, people, requests } = repositories;
  const folders = needs.createFolders(repositories.knownPeople);
  const runs = new RunRecords();
  const gateway = needs.createGateway({ folders, people, runs, mailServers, logger, timers });
  const readModel = new RequestReadModel({ gateway, repository: requests, clock, logger });
  const check = new RecordCheck({
    gateway,
    repository: requests,
    readModel,
    jobs: repositories.openJobs,
    runs,
    folderDetails,
    logger,
  });
  const events = new Events({
    repository: repositories.events,
    access,
    // There is no channel outside the app yet. #76 puts `OutsideMessages` here.
    outside: { send: () => undefined },
    clock,
    ids,
    logger,
  });
  const upToDate = new UpToDate({
    readModel,
    repository: requests,
    events,
    mailboxes: NO_MAILBOXES,
    ids,
    timers,
    logger,
  });
  // Inside the check, so that the person is still held while their list is brought up to date.
  const handlers = new AfterJobs({ upToDate, repository: requests, timers }).around(
    createJobHandlers({ people, folderDetails, gateway, logger }),
  );
  return new Worker({
    folders,
    newFolders: new NewPersonFolders(people, folders, logger),
    replies: new ReplyKeeper({ repository: repositories.replies, clock, ids, logger }),
    // The queue has to be the guarded one too. With the plain one, nobody gets a second job.
    runner: new JobRunner({
      ...check.guard(handlers, repositories.jobRepository),
      access,
      events,
      clock,
      timers,
      ids,
      logger,
    }),
    upToDate,
    logger,
  });
}

/** Nobody can connect a mailbox yet, so no job uses one. #173 puts the real one here. */
const NO_MAILBOXES: MailboxConnections = { needsNewConnection: () => Promise.resolve() };

/** What limits the jobs on this system, for the server at its start and for the check command. */
export function findJobLimitsHere({ jobIsolation, jobPython }: JobSettings): Promise<JobLimits> {
  return findJobLimits(jobIsolation, {
    check: (acceptWeaker) => checkSandbox({ python: jobPython, acceptWeaker }),
    isKeyOpen: () => isKeyOpen(),
  });
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class RandomUuidGenerator implements IdGenerator {
  newId(): string {
    return randomUUID();
  }
}
