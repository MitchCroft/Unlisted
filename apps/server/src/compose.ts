import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  Argon2PasswordHasher,
  RandomTokenGenerator,
  SignedKnownBrowsers,
} from '@unlisted/auth-local';
import {
  AccessService,
  Accounts,
  ActOnLetters,
  AfterJobs,
  CredentialReader,
  Events,
  FailedSignIns,
  FirstAdmin,
  MailServerCheck,
  NO_MAIL_SERVER_ALLOWED,
  NewPersonFolders,
  OpenQuestions,
  PasswordSignIn,
  People,
  RecordCheck,
  Replies,
  ReplyKeeper,
  RequestReadModel,
  RunRecords,
  SendApproved,
  Sessions,
  SignInLimits,
  StoredMailboxes,
  UpToDate,
  type AccessRepository,
  type AccountRepository,
  type AllowedMailServers,
  type AuditRepository,
  type Clock,
  type CredentialRepository,
  type DailyLimit,
  type EventRepository,
  type FolderDetails,
  type IdGenerator,
  type JobRepository,
  type KnownBrowsers,
  type KnownPeople,
  type Logger,
  type MailboxConnections,
  type NameLookup,
  type OpenJobs,
  type PasswordAuthProvider,
  type PasswordHasher,
  type PersonFolders,
  type PersonRepository,
  type ReplyRepository,
  type RequestRepository,
  type SecretBox,
  type SendingRepository,
  type SessionRepository,
  type Timers,
  type TokenGenerator,
  type UpstreamRuns,
} from '@unlisted/core';
import {
  createAccountRepository,
  createAuditRepository,
  credentialRepositoryFor,
  createEventRepository,
  createFolderDetails,
  createJobRepository,
  createKnownPeople,
  createOpenJobs,
  createPersonRepository,
  createReplyRepository,
  createRequestRepository,
  createSendingRepository,
  createSessionRepository,
  databasePort,
  openDatabase,
  type DatabaseOptions,
} from '@unlisted/db';
import { DiskPersonFolders, JobQueue, JobRunner } from '@unlisted/jobs';
import {
  JURISDICTION_EXPORT,
  checkSandbox,
  PackageFolderVersionReader,
  SubprocessMailCheck,
  SubprocessUpstreamGateway,
  UpstreamMcpClient,
  upstreamMcpCommand,
  VersionCheckedGateway,
  type SandboxedUpstream,
} from '@unlisted/upstream-adapter';
import { SessionActorSource } from './auth/session-actor-source.js';
import { SignInCookies } from './auth/sign-in-cookies.js';
import { AesGcmSecretBox } from './infrastructure/aes-gcm-secret-box.js';
import { NodeTextHash } from './infrastructure/node-text-hash.js';
import { SystemNameLookup } from './infrastructure/system-name-lookup.js';
import type { AppConfig, JobSettings } from './config.js';
import type { ActorSource } from './http/access/access-gate.js';
import { findJobLimits, type JobLimits } from './job-isolation/find-job-limits.js';
import { isKeyOpen } from './job-isolation/is-key-open.js';
import { DetailsHandOver } from './people/details-hand-over.js';
import { KnownPlaces } from './people/known-places.js';
import { PersonAnswers } from './people/person-answers.js';
import type { WebApp } from './web/read-web-app.js';
import { createWritingHandlers } from './worker/job-handlers.js';
import { JobStarts } from './worker/job-starts.js';
import { Worker } from './worker/worker.js';
import { onlyWriting, withoutReadingMail, type ServerGateway } from './worker/writing-gateway.js';

/** Everything the application needs, built once. Services receive these through constructors. */
export interface Container {
  readonly config: AppConfig;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly secretBox: SecretBox;
  readonly access: AccessService;
  readonly accounts: Accounts;
  readonly sessions: Sessions;
  readonly firstAdmin: FirstAdmin;
  /** Undefined when nobody signs in with a password. */
  readonly passwordSignIn: PasswordAuthProvider | undefined;
  /** Counts for the whole server. Stop it before the database is closed. */
  readonly failedSignIns: FailedSignIns;
  readonly signInCookies: SignInCookies;
  readonly sessionActors: SessionActorSource;
  /** Goes before everything that connects to a mail server that somebody typed in. */
  readonly mailServers: MailServerCheck;
  readonly actorSource: ActorSource;
  /** The only way for a request to have something done by upstream. */
  readonly jobStarts: JobStarts;
  readonly places: KnownPlaces;
  /** The only way for a request to see or change a person. */
  readonly people: People;
  readonly personAnswers: PersonAnswers;
  readonly detailsHandOver: DetailsHandOver;
  /** Undefined when it was not built. */
  readonly webApp: WebApp | undefined;
}

/**
 * The ports the composition root cannot build on its own. Production wiring in main.ts supplies
 * real ones. Tests supply fakes, so nothing else in the app ever chooses an implementation.
 */
export interface Adapters extends Pick<Repositories, UsedByRequests> {
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  /** The same ones as for the jobs. */
  readonly folders: PersonFolders;
  /** Optional: defaults to AES-256-GCM with the configured master key. */
  readonly secretBox?: SecretBox;
  /** Optional: defaults to asking the system. */
  readonly names?: NameLookup;
  /** Optional: which mail servers an admin allowed. Defaults to none until there is a list (#460). */
  readonly allowedMailServers?: AllowedMailServers;
  /** Optional: who a request comes from. Defaults to the session in its cookie. */
  readonly actorSource?: ActorSource;
  /** Optional: defaults to Argon2id. */
  readonly passwordHasher?: PasswordHasher;
  /** Optional: defaults to 256 random bits, stored as a SHA-256 hash. */
  readonly tokens?: TokenGenerator;
  /** Optional: defaults to marks that are signed with a key from the configured master key. */
  readonly knownBrowsers?: KnownBrowsers;
  /** Optional: the built web app. Without it the server has no pages. */
  readonly webApp?: WebApp | undefined;
}

/**
 * The composition root: the only place that chooses concrete implementations (manual constructor
 * injection, no container library or decorators). See docs/architecture/dependency-injection.md.
 */
export function compose(config: AppConfig, adapters: Adapters): Container {
  const { clock, timers, logger, ids, accountRepository, jobRepository } = adapters;
  const { folders, folderDetails, knownPeople, requests } = adapters;
  const access = new AccessService(adapters.accessRepository);
  const hasher = adapters.passwordHasher ?? new Argon2PasswordHasher();
  const tokens = adapters.tokens ?? new RandomTokenGenerator();
  const ways = config.waysToSignIn;
  const accounts = new Accounts({ repository: accountRepository, hasher, ids, ways });
  const sessions = new Sessions({
    repository: adapters.sessionRepository,
    tokens,
    ids,
    clock,
    logger,
    limits: config.sessionLimits,
  });
  // One of each, because they count for the whole server.
  const failedSignIns = new FailedSignIns({ audit: adapters.auditRepository, ids, timers, logger });
  const limits = new SignInLimits(timers);
  const passwordSignIn = ways.password
    ? new PasswordSignIn({
        accounts: accountRepository,
        sessions,
        hasher,
        browsers: adapters.knownBrowsers ?? new SignedKnownBrowsers(config.masterKey, clock),
        limits,
        failed: failedSignIns,
        logger,
        timers,
      })
    : undefined;
  const signInCookies = new SignInCookies(config);
  const sessionActors = new SessionActorSource({ cookies: signInCookies, sessions, tokens });
  const jobStarts = new JobStarts(new JobQueue(jobRepository, access, clock, ids), access, timers);
  const places = new KnownPlaces(JURISDICTION_EXPORT);
  const people = new People({
    repository: adapters.people,
    access,
    folders,
    audit: adapters.auditRepository,
    places: places.list,
    clock,
    ids,
    logger,
  });
  const replies = new Replies({ repository: adapters.replies, access, clock, logger });
  return {
    config,
    clock,
    timers,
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
    accounts,
    sessions,
    firstAdmin: new FirstAdmin({ accounts, tokens, timers, logger, ways }),
    passwordSignIn,
    failedSignIns,
    signInCookies,
    sessionActors,
    actorSource: adapters.actorSource ?? sessionActors,
    jobStarts,
    places,
    people,
    personAnswers: new PersonAnswers({
      access,
      accounts,
      people,
      replies,
      requests,
      places,
      clock,
    }),
    detailsHandOver: new DetailsHandOver({ jobStarts, folderDetails, knownPeople, places, logger }),
    webApp: adapters.webApp,
  };
}

/** What the server keeps in its database. */
export interface Repositories {
  readonly accessRepository: AccessRepository;
  readonly accountRepository: AccountRepository;
  readonly sessionRepository: SessionRepository;
  readonly auditRepository: AuditRepository;
  readonly people: PersonRepository;
  readonly knownPeople: KnownPeople;
  readonly folderDetails: FolderDetails;
  readonly jobRepository: JobRepository;
  readonly openJobs: OpenJobs;
  readonly requests: RequestRepository;
  readonly replies: ReplyRepository;
  readonly sendings: SendingRepository;
  readonly events: EventRepository;
  /** The passwords in it are sealed. */
  readonly credentials: CredentialRepository;
}

/** Those that `compose` needs. The others are for the jobs. */
export type UsedByRequests =
  | 'accessRepository'
  | 'accountRepository'
  | 'sessionRepository'
  | 'auditRepository'
  | 'people'
  | 'knownPeople'
  | 'folderDetails'
  | 'jobRepository'
  | 'requests'
  | 'replies';

export interface OpenRepositories extends Repositories {
  readonly close: () => Promise<void>;
}

/** Opens the configured database, with everything that the app stores in it. */
export async function openRepositories(options: DatabaseOptions): Promise<OpenRepositories> {
  const database = await openDatabase(options);
  const { clock } = options;
  return {
    accessRepository: database.accessRepository,
    accountRepository: createAccountRepository(database, clock),
    sessionRepository: createSessionRepository(database, clock),
    auditRepository: createAuditRepository(database, clock),
    people: createPersonRepository(database),
    knownPeople: createKnownPeople(database, clock),
    folderDetails: createFolderDetails(database),
    jobRepository: createJobRepository(database),
    openJobs: createOpenJobs(database),
    requests: createRequestRepository(database),
    replies: createReplyRepository(database),
    sendings: createSendingRepository(database, options.clock),
    events: createEventRepository(database),
    credentials: credentialRepositoryFor(database),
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

/** What the people and the jobs need besides the database. Tests supply fakes. */
export interface JobAdapters {
  readonly createFolders: (people: KnownPeople) => PersonFolders;
  readonly createGateway: (needs: GatewayNeeds) => ServerGateway;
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
      return withoutReadingMail(new VersionCheckedGateway(gateway, installed));
    },
  };
}

/** A job may connect to none of them. */
function ownPorts({ databaseUrl, port }: AppConfig): readonly number[] {
  const ofDatabase = databasePort(databaseUrl);
  return ofDatabase === undefined ? [port] : [port, ofDatabase];
}

export interface WorkerNeeds extends Pick<JobAdapters, 'createGateway'> {
  /** The same ones as in `Adapters`. */
  readonly folders: PersonFolders;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  /** `access`, `mailServers` and `secretBox` are the ones of the `Container`. */
  readonly access: AccessService;
  readonly mailServers: MailServerCheck;
  readonly secretBox: SecretBox;
  readonly daily: DailyLimit;
  readonly repositories: Repositories;
}

/**
 * What runs the jobs. There is one of each part for the whole process: `RecordCheck` remembers what is in
 * the log, and it and the gateway have to talk about the same `RunRecords`.
 */
export function composeWorker(needs: WorkerNeeds): Worker {
  const { access, clock, folders, ids, logger, mailServers, repositories, timers } = needs;
  const { auditRepository: audit, credentials, folderDetails, people } = repositories;
  const { requests, sendings } = repositories;
  const runs = new RunRecords();
  const gateway = needs.createGateway({ folders, people, runs, mailServers, logger, timers });
  const readModel = new RequestReadModel({
    gateway,
    repository: requests,
    sendings,
    clock,
    logger,
  });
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
  const hash = new NodeTextHash();
  // One for all jobs, because it remembers what it has logged.
  const reader = new CredentialReader(credentials, needs.secretBox, logger);
  const questions = new OpenQuestions({ sendings, readModel, logger });
  const afterJobs = new AfterJobs({ upToDate, repository: requests, timers });
  // `AfterJobs` is around the questions: the look at the record that they take tells nobody what is new.
  // Both are inside the check, so that the person is still held, and only a folder that was checked is read.
  const handlers = afterJobs.around(
    questions.guard({
      ...createWritingHandlers({
        ...{ people, folderDetails, questions, logger },
        gateway: onlyWriting(gateway),
      }),
      send_approved: new SendApproved({
        ...{ access, clock, folderDetails, gateway, hash, ids, logger, people, requests, sendings },
        mailboxes: new StoredMailboxes(credentials, reader, hash),
        daily: needs.daily,
      }),
      act: new ActOnLetters({ access, audit, gateway, hash, ids, logger, requests, sendings }),
    }),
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
