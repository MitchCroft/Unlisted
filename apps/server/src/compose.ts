import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  Argon2PasswordHasher,
  RandomTokenGenerator,
  SignedKnownBrowsers,
} from '@unlisted/auth-local';
import { OidcSignIn } from '@unlisted/auth-oidc';
import {
  AccessService,
  Accounts,
  ActOnLetters,
  AfterJobs,
  Channels,
  CredentialReader,
  CredentialStore,
  Events,
  FailedSignIns,
  ForAWhile,
  FirstAdmin,
  FirstPassword,
  HoldMessages,
  ListWaitingForms,
  MailServerCheck,
  MailServersForAdmins,
  Messages,
  MailboxLooks,
  MayRemind,
  MailboxTests,
  Mailboxes,
  NewPersonFolders,
  PlacesInUse,
  KeptBackReminders,
  LargeRecords,
  OpenQuestions,
  OutsideMessages,
  Invitations,
  Links,
  OwnPassword,
  PasswordLinks,
  PasswordSignIn,
  PastedAnswers,
  People,
  PeopleOnHold,
  ReadReplies,
  RecordCheck,
  RefreshTokens,
  RemindersWait,
  Replies,
  ReplyKeeper,
  RequestReadModel,
  RunRecords,
  SendApproved,
  Sendings,
  ServiceAccounts,
  ServiceConnections,
  ServiceSessions,
  ServiceSignIn,
  ServiceSignOut,
  SignOutProofs,
  Sessions,
  SignInLimits,
  StoredMailboxes,
  StoredMailboxesToLookInto,
  UnclearMail,
  UpToDate,
  settledBy,
  type AccessRepository,
  type AccountRepository,
  type AuditRepository,
  type ChannelRepository,
  type Clock,
  type CredentialRepository,
  type DailyLimit,
  type EventRepository,
  type FolderDetails,
  type IdGenerator,
  type JobHandlers,
  type JobRepository,
  type KnownBrowsers,
  type KnownPeople,
  type Logger,
  type MailCheck,
  type MailServerListRepository,
  type NameLookup,
  type NotifyChannel,
  type OpenJobs,
  type PasswordAuthProvider,
  type PasswordHasher,
  type PastedAnswerRepository,
  type PersonFolders,
  type PersonRepository,
  type MailboxLookRepository,
  type RecordSizes,
  type ReplyRepository,
  type ReplyTextReader,
  type RequestRepository,
  type SecretBox,
  type SendingRepository,
  type ServiceAccountRepository,
  type ServiceAuthProvider,
  type LinkChange,
  type LinkRefusal,
  type LinkRepository,
  type SessionRepository,
  type Timers,
  type TokenGenerator,
  type UpstreamRuns,
  type ScheduleRepository,
  type WaitingFormRepository,
  type SignedInAnew,
  type WaitingPerson,
  type WaysToSignIn,
} from '@unlisted/core';
import {
  createAccountRepository,
  createAllowedMailServers,
  createAuditRepository,
  createChannelRepository,
  credentialRepositoryFor,
  createEventRepository,
  createFolderDetails,
  createJobRepository,
  createKnownPeople,
  createOpenJobs,
  createPastedAnswerRepository,
  createPersonRepository,
  createMailboxLookRepository,
  createReplyRepository,
  createRequestRepository,
  createSendingRepository,
  createServiceAccountRepository,
  createLinkRepository,
  createScheduleRepository,
  createSessionRepository,
  createWaitingFormRepository,
  databasePort,
  openDatabase,
  openExistingDatabase,
  type DatabaseOptions,
} from '@unlisted/db';
import { DiskPersonFolders, JobQueue, JobRunner, NodeTimers, Scheduler } from '@unlisted/jobs';
import { NtfyChannel } from '@unlisted/notify-ntfy';
import {
  JURISDICTION_EXPORT,
  checkSandbox,
  readHistoryLine,
  PackageFolderVersionReader,
  StateFileSizes,
  SubprocessMailCheck,
  SubprocessReplyTextReader,
  SubprocessUpstreamGateway,
  UpstreamMcpClient,
  upstreamMcpCommand,
  VersionCheckedGateway,
  checkInstalledVersion,
  placeInUse,
  type SandboxedUpstream,
} from '@unlisted/upstream-adapter';
import { AuditAnswers } from './audit/audit-answers.js';
import { connectionRule } from './auth/connection-rule.js';
import { SessionActorSource } from './auth/session-actor-source.js';
import { SignInCookies } from './auth/sign-in-cookies.js';
import { AesGcmSecretBox } from './infrastructure/aes-gcm-secret-box.js';
import { NodeTextHash } from './infrastructure/node-text-hash.js';
import { SystemNameLookup } from './infrastructure/system-name-lookup.js';
import type { ServiceSettings } from './config-sign-in.js';
import type { AppConfig, JobSettings } from './config.js';
import { DailyLook, cleanUpsFor } from './daily-look.js';
import type { ActorSource } from './http/access/access-gate.js';
import { findJobLimits, type JobLimits } from './job-isolation/find-job-limits.js';
import { isKeyOpen } from './job-isolation/is-key-open.js';
import { GoneByFolder, type WentSoFar } from './letters/gone-by-folder.js';
import { LetterAnswers } from './letters/letter-answers.js';
import { LetterDecisions } from './letters/letter-decisions.js';
import { ChannelAnswers } from './notifications/channel-answers.js';
import { MessageAnswers } from './notifications/message-answers.js';
import { DetailsHandOver } from './people/details-hand-over.js';
import { FewerCompanies } from './people/fewer-companies.js';
import { KnownPlaces } from './people/known-places.js';
import { PersonAnswers } from './people/person-answers.js';
import { SetUpEnd } from './people/set-up-end.js';
import { AnswersByHand } from './replies/answers-by-hand.js';
import { ReplyAnswers } from './replies/reply-answers.js';
import { ReplyMeanings } from './replies/reply-meanings.js';
import { CountedLetters } from './requests/counted-letters.js';
import { RequestAnswers, type HoldOf } from './requests/request-answers.js';
import { lookAtService } from './start-check/sign-in-service.js';
import { StartCheck } from './start-check/start-check.js';
import type { WayBack } from './way-back/command.js';
import type { WebApp } from './web/read-web-app.js';
import { createWritingHandlers } from './worker/job-handlers.js';
import { JobStarts } from './worker/job-starts.js';
import { LettersSoFar } from './worker/letters-so-far.js';
import { Worker } from './worker/worker.js';
import {
  onlyAnswering,
  onlyForServer,
  onlyListing,
  onlyReading,
  onlyWriting,
  withoutReadingMail,
  type ServerGateway,
} from './worker/writing-gateway.js';

/** Everything the application needs, built once. Services receive these through constructors. */
export interface Container {
  readonly config: AppConfig;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  /** For `composeWorker`. No route may use it, and a lint rule sees to that. */
  readonly secretBox: SecretBox;
  readonly access: AccessService;
  readonly accounts: Accounts;
  readonly sessions: Sessions;
  readonly firstAdmin: FirstAdmin;
  /** Undefined when nobody signs in with a password. */
  readonly passwordSignIn: PasswordAuthProvider | undefined;
  readonly ownPassword: OwnPassword;
  readonly links: Links;
  readonly invitations: Invitations;
  readonly passwordLinks: PasswordLinks;
  /** The next six are undefined when nobody signs in through a service. This one only asks it. */
  readonly signInService: ServiceAuthProvider | undefined;
  readonly serviceSignIn: ServiceSignIn | undefined;
  /** Where somebody signs out at the service, whose session began there. */
  readonly serviceSignOut: ServiceSignOut | undefined;
  readonly signOutProofs: SignOutProofs | undefined;
  /** Connects an account that has a password with somebody from the service. */
  readonly serviceConnections: ServiceConnections | undefined;
  /** Lets somebody choose one whose account came from the service. */
  readonly firstPassword: FirstPassword | undefined;
  /** Asks the service again about those who came through it. */
  readonly serviceSessions: ServiceSessions | undefined;
  /** Counts for the whole server. Stop it before the database is closed. */
  readonly failedSignIns: FailedSignIns;
  readonly signInCookies: SignInCookies;
  readonly sessionActors: SessionActorSource;
  /** Goes before everything that connects to a mail server that somebody typed in. */
  readonly mailServers: MailServerCheck;
  /** The only way for a request to see or change which mail servers are allowed. */
  readonly mailServersForAdmins: MailServersForAdmins;
  readonly actorSource: ActorSource;
  /** The only way for a request to have something done by upstream. */
  readonly jobStarts: JobStarts;
  /** The only way for a request to see or change a mailbox. It never gives a password back. */
  readonly mailboxes: Mailboxes;
  readonly places: KnownPlaces;
  /** The only way for a request to see or change a person. */
  readonly people: People;
  readonly replies: Replies;
  /** What the pages see of the replies, and "Check now". */
  readonly replyAnswers: ReplyAnswers;
  /** "Add an answer": one that came by post, by phone or in the spam. */
  readonly answersByHand: AnswersByHand;
  /** The only way for a request to see or mark the messages of an account. */
  readonly messageAnswers: MessageAnswers;
  /** The same for its channels outside the app. It never gives a topic or another secret back. */
  readonly channelAnswers: ChannelAnswers;
  /** For `composeWorker`: every channel that there is. */
  readonly notifyChannels: readonly NotifyChannel[];
  readonly looks: MailboxLooks;
  /** For `composeWorker`, which fills it. It is in memory only. */
  readonly unclearMail: UnclearMail;
  readonly personAnswers: PersonAnswers;
  readonly detailsHandOver: DetailsHandOver;
  readonly fewerCompanies: FewerCompanies;
  readonly setUpEnd: SetUpEnd;
  /** The only way for a request to see the requests of a person, and what the app did for them. */
  readonly requestAnswers: RequestAnswers;
  readonly auditAnswers: AuditAnswers;
  /** The job that writes them counts them, and the overview shows it. The same one for both. */
  readonly lettersSoFar: LettersSoFar;
  /** The jobs, the daily look and the pages use the same one. It is in memory only. */
  readonly largeRecords: LargeRecords;
  /** The only way for a request to see the letters of a person. */
  readonly letterAnswers: LetterAnswers;
  /** The only way for a request to let letters go, or to decide anything else about them. */
  readonly letterDecisions: LetterDecisions;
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
  /** Optional: defaults to asking the disk. */
  readonly recordSizes?: RecordSizes;
  /** Optional: defaults to AES-256-GCM with the configured master key. */
  readonly secretBox?: SecretBox;
  /** Optional: defaults to asking the system. */
  readonly names?: NameLookup;
  /** Optional: every channel outside the app that there is. Defaults to ntfy. */
  readonly notifyChannels?: readonly NotifyChannel[];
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

interface ServiceParts {
  readonly adapters: Adapters;
  readonly names: NameLookup;
  readonly tokens: TokenGenerator;
  readonly secretBox: SecretBox;
  readonly ways: WaysToSignIn;
  readonly failed: FailedSignIns;
}

/** What people who come through the sign-in service need, without what makes a session. */
function composeService(service: ServiceSettings, parts: ServiceParts) {
  const { adapters, names, tokens, secretBox, ways, failed } = parts;
  const { clock, ids, logger, timers } = adapters;
  const { issuer } = service.connection;
  const signInService = new OidcSignIn(service.connection, {
    ...{ names, timers, tokens },
    mayConnect: connectionRule({ ...service, issuer }),
  });
  const accounts = new ServiceAccounts({
    repository: adapters.serviceAccountRepository,
    ...{ ids, logger, timers, failed },
    ways: { ...ways, service: issuer },
    rules: service.rules,
  });
  const refreshTokens = new RefreshTokens(secretBox, issuer);
  const serviceSessions = new ServiceSessions({
    ...{ provider: signInService, accounts, refreshTokens, clock, timers, logger },
    repository: adapters.sessionRepository,
    askAgainAfterMs: service.askAgainAfterMs,
  });
  return { signInService, accounts, refreshTokens, serviceSessions };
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
  const accounts = new Accounts({
    ...{ repository: accountRepository, hasher, ids, ways },
    deciding: config.service?.rules.adminGroup === undefined ? undefined : ways.service,
  });
  const secretBox = adapters.secretBox ?? new AesGcmSecretBox(config.masterKey);
  const names = adapters.names ?? new SystemNameLookup();
  // One of each, because they count for the whole server.
  const failedSignIns = new FailedSignIns({ audit: adapters.auditRepository, ids, timers, logger });
  const { service } = config;
  const fromService =
    service &&
    composeService(service, {
      ...{ adapters, names, tokens, secretBox, ways, failed: failedSignIns },
    });
  const sessions = new Sessions({
    repository: adapters.sessionRepository,
    tokens,
    ids,
    clock,
    logger,
    limits: config.sessionLimits,
    ways,
    service: fromService?.serviceSessions,
  });
  const limits = new SignInLimits(timers);
  // Also without passwords to sign in with, because connecting an account asks for its password.
  const forPasswords = {
    accounts: accountRepository,
    sessions,
    hasher,
    browsers: adapters.knownBrowsers ?? new SignedKnownBrowsers(config.masterKey, clock),
    limits,
    failed: failedSignIns,
    logger,
    timers,
  };
  const passwordSignIn = ways.password ? new PasswordSignIn(forPasswords) : undefined;
  const ownPassword = new OwnPassword({ ...forPasswords, ids, ways });
  const links = new Links({
    ...{ repository: adapters.linkRepository, baseUrl: config.baseUrl, ways },
    ...{ tokens, ids, clock, timers, logger },
  });
  const invitations = new Invitations({ links, hasher, ids, logger, timers, ways });
  const passwordLinks = new PasswordLinks({ links, hasher, ways });
  const waiting = new ForAWhile<WaitingPerson>(timers);
  const signedInAnew = new ForAWhile<SignedInAnew>(timers);
  const signOutProofs = fromService && new SignOutProofs({ sessions, tokens, timers, logger });
  const serviceSignOut =
    fromService &&
    signOutProofs &&
    new ServiceSignOut({
      ...{ provider: fromService.signInService, proofs: signOutProofs, timers, logger },
    });
  const serviceSignIn =
    fromService &&
    signOutProofs &&
    new ServiceSignIn({
      ...{ provider: fromService.signInService, sessions, tokens, waiting, logger, timers },
      ...{ accounts: fromService.accounts, refreshTokens: fromService.refreshTokens },
      ...{ signedInAnew, proofs: signOutProofs },
    });
  const serviceConnections =
    fromService &&
    signOutProofs &&
    serviceSignIn &&
    new ServiceConnections({
      ...{ ...forPasswords, waiting, tokens, ways, signIn: serviceSignIn },
      ...{ service: fromService.accounts, refreshTokens: fromService.refreshTokens },
      proofs: signOutProofs,
    });
  const firstPassword =
    fromService &&
    new FirstPassword({
      ...{ service: fromService.accounts, signedInAnew },
      ...{ sessions, hasher, timers, tokens, ways },
    });
  const signInCookies = new SignInCookies(config);
  const sessionActors = new SessionActorSource({ cookies: signInCookies, sessions, tokens });
  const queue = new JobQueue(jobRepository, access, clock, ids);
  const jobStarts = new JobStarts(queue, access, timers);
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
  const mailServers = new MailServerCheck({
    names,
    allowed: adapters.allowedMailServers,
    timers,
    logger,
  });
  const mailServersForAdmins = new MailServersForAdmins({
    repository: adapters.allowedMailServers,
    audit: adapters.auditRepository,
    ids,
    logger,
    ownPorts: ownPorts(config),
  });
  const mailboxes = new Mailboxes({
    access,
    people,
    repository: adapters.people,
    store: new CredentialStore(adapters.credentialRepository, secretBox, ids),
    mailServers,
    openJobs: adapters.openJobs,
    // Its own limits count what a test costs, so it does not go through `JobStarts`.
    queue,
    audit: adapters.auditRepository,
    ids,
    timers,
    logger,
    ownPorts: ownPorts(config),
  });
  const replies = new Replies({
    ...{ repository: adapters.replies, access, ids, clock, logger },
    audit: adapters.auditRepository,
    mailboxes: adapters.credentialRepository,
  });
  const { openJobs, sendings } = adapters;
  const hash = new NodeTextHash();
  const lettersSoFar = new LettersSoFar();
  const largeRecords = new LargeRecords({
    ...{ people: adapters.people, timers, logger },
    sizes: adapters.recordSizes ?? new StateFileSizes(folders),
  });
  const credentials = new CredentialStore(adapters.credentialRepository, secretBox, ids);
  const remindersWait = new RemindersWait({ looks: adapters.looks, mailboxes: credentials });
  const keptBackReminders = new KeptBackReminders({ repository: requests, logger });
  const unclearMail = new UnclearMail(clock);
  const countedLetters = new CountedLetters({ requests, sendings, hash });
  const notifyChannels = adapters.notifyChannels ?? [
    new NtfyChannel({
      ...{ names, timers, tokens },
      appServer: config.messages.ntfyServer,
      allowed: config.messages.allowed,
    }),
  ];
  const goneByFolder = new GoneByFolder({ openJobs, logger });
  const letterDecisions = new LetterDecisions({
    ...{ access, sendings, requests, jobStarts, goneByFolder, hash, timers, jobs: jobRepository },
    readHistoryLine,
    decide: new Sendings({
      ...{ access, requests, sendings, remindersWait, hash, clock, ids },
      ...{ people: adapters.people, mailboxes: credentials, keptBackReminders },
    }),
  });
  const requestAnswers = new RequestAnswers({
    countedLetters,
    lettersSoFar,
    largeRecords,
    access,
    accounts,
    people,
    requests,
    keptBackReminders,
    folderDetails,
    replies,
    jobs: jobRepository,
    sendings,
    events: adapters.events,
    mailboxes: credentials,
    looks: adapters.looks,
    forms: adapters.waitingForms,
    places,
    readHistoryLine,
    hash,
    clock,
    ids,
    logger,
  });
  return {
    config,
    clock,
    timers,
    logger,
    ids,
    secretBox,
    access,
    mailServers,
    mailServersForAdmins,
    mailboxes,
    accounts,
    sessions,
    firstAdmin: new FirstAdmin({ accounts, tokens, timers, logger, ways }),
    passwordSignIn,
    ownPassword,
    links,
    invitations,
    passwordLinks,
    signInService: fromService?.signInService,
    serviceSignIn,
    serviceSignOut,
    signOutProofs,
    serviceConnections,
    firstPassword,
    serviceSessions: fromService?.serviceSessions,
    failedSignIns,
    signInCookies,
    sessionActors,
    actorSource: adapters.actorSource ?? sessionActors,
    jobStarts,
    places,
    people,
    replies,
    replyAnswers: new ReplyAnswers({
      meanings: new ReplyMeanings({
        ...{ access, replies, requests, keptBackReminders, sendings, jobStarts },
        ...{ jobs: jobRepository, readHistoryLine, hash, clock, ids },
      }),
      ...{ access, accounts, replies, requests, jobs: jobRepository, looks: adapters.looks },
      people,
      ...{ unclearMail, mailboxes: credentials, jobStarts, hash },
    }),
    answersByHand: new AnswersByHand({
      ...{ access, requests, letterDecisions, hash },
      ...{ answers: adapters.pastedAnswers, replies: adapters.replies },
    }),
    messageAnswers: new MessageAnswers({
      messages: new Messages({ repository: adapters.events, access, clock, logger }),
      ...{ people, requestAnswers, personRepository: adapters.people },
    }),
    channelAnswers: new ChannelAnswers({
      repository: adapters.channels,
      channels: new Channels({
        ...{ repository: adapters.channels, plugins: notifyChannels, store: credentials, ids },
        ...{ audit: adapters.auditRepository, logger },
      }),
      appServer: config.messages.ntfyServer,
    }),
    notifyChannels,
    looks: new MailboxLooks({
      ...{ repository: adapters.looks, jobs: jobRepository, access, clock },
    }),
    unclearMail,
    personAnswers: new PersonAnswers({
      countedLetters,
      access,
      accounts,
      people,
      mailboxes,
      replies,
      requests,
      keptBackReminders,
      places,
      clock,
    }),
    fewerCompanies: new FewerCompanies({ letterDecisions, logger }),
    detailsHandOver: new DetailsHandOver({ jobStarts, folderDetails, knownPeople, places, logger }),
    setUpEnd: new SetUpEnd({
      ...{ access, people, mailboxes, jobStarts, places },
      repository: adapters.people,
    }),
    auditAnswers: new AuditAnswers({
      ...{ access, accounts, requests, clock, logger },
      audit: adapters.auditRepository,
      keptForDays: config.auditKeptForDays,
    }),
    lettersSoFar,
    largeRecords,
    requestAnswers,
    letterAnswers: new LetterAnswers({
      ...{ access, people, requests, sendings, openJobs, places, readHistoryLine, folderDetails },
      ...{ goneByFolder, remindersWait, keptBackReminders, replies, countedLetters },
      ...{ hash, clock, logger, jobs: jobRepository, mailboxes: credentials, daily: config.daily },
    }),
    letterDecisions,
    webApp: adapters.webApp,
  };
}

/** What the server keeps in its database. */
export interface Repositories {
  readonly accessRepository: AccessRepository;
  readonly accountRepository: AccountRepository;
  readonly serviceAccountRepository: ServiceAccountRepository;
  readonly sessionRepository: SessionRepository;
  readonly linkRepository: LinkRepository<LinkChange, LinkRefusal>;
  readonly auditRepository: AuditRepository;
  readonly people: PersonRepository;
  readonly knownPeople: KnownPeople;
  readonly folderDetails: FolderDetails;
  readonly jobRepository: JobRepository;
  /** The passwords in it are sealed. */
  readonly credentialRepository: CredentialRepository;
  /** Which mail servers an admin allowed. Only the database says so: no setting and no adapter can. */
  readonly allowedMailServers: MailServerListRepository;
  readonly openJobs: OpenJobs;
  readonly requests: RequestRepository;
  readonly replies: ReplyRepository;
  readonly looks: MailboxLookRepository;
  readonly sendings: SendingRepository;
  readonly events: EventRepository;
  /** Channels outside the app. Their secrets are in `credentialRepository`. */
  readonly channels: ChannelRepository;
  /** Texts on their way to the removal tool. Each goes when its job has ended. */
  readonly pastedAnswers: PastedAnswerRepository;
  readonly waitingForms: WaitingFormRepository;
  /** When the daily round of each person comes. */
  readonly schedule: ScheduleRepository;
}

/** Those that `compose` needs. The others are for the jobs. */
export type UsedByRequests =
  | 'accessRepository'
  | 'accountRepository'
  | 'serviceAccountRepository'
  | 'sessionRepository'
  | 'linkRepository'
  | 'auditRepository'
  | 'people'
  | 'knownPeople'
  | 'folderDetails'
  | 'jobRepository'
  | 'credentialRepository'
  | 'allowedMailServers'
  | 'openJobs'
  | 'requests'
  | 'replies'
  | 'looks'
  | 'sendings'
  | 'events'
  | 'channels'
  | 'pastedAnswers'
  | 'waitingForms';

export interface OpenRepositories extends Repositories {
  readonly close: () => Promise<void>;
}

/** Opens the configured database, with everything that the app stores in it. */
export async function openRepositories(options: DatabaseOptions): Promise<OpenRepositories> {
  const database = await openDatabase(options);
  const { clock } = options;
  return {
    accessRepository: database.accessRepository,
    accountRepository: createAccountRepository(database, clock, options.logger),
    serviceAccountRepository: createServiceAccountRepository(database, clock),
    sessionRepository: createSessionRepository(database, clock),
    linkRepository: createLinkRepository(database, clock),
    auditRepository: createAuditRepository(database, clock),
    people: createPersonRepository(database),
    knownPeople: createKnownPeople(database, clock),
    folderDetails: createFolderDetails(database),
    jobRepository: createJobRepository(database),
    credentialRepository: credentialRepositoryFor(database),
    allowedMailServers: createAllowedMailServers(database),
    openJobs: createOpenJobs(database),
    requests: createRequestRepository(database),
    replies: createReplyRepository(database),
    looks: createMailboxLookRepository(database),
    sendings: createSendingRepository(database, options.clock),
    events: createEventRepository(database),
    channels: createChannelRepository(database),
    pastedAnswers: createPastedAnswerRepository(database),
    waitingForms: createWaitingFormRepository(database),
    schedule: createScheduleRepository(database),
    close: () => database.close(),
  };
}

/**
 * What the command needs that lets an admin in again. It opens the database that is there, beside an app that
 * runs or is stopped, and never makes or migrates one.
 */
export async function openWayBack(
  { databaseUrl: url, waysToSignIn: ways, baseUrl }: AppConfig,
  logger: Logger,
): Promise<WayBack> {
  const clock = new SystemClock();
  const database = await openExistingDatabase({ url, logger, userId: process.geteuid?.() });
  return {
    accounts: createAccountRepository(database, clock, logger),
    links: new Links({
      repository: createLinkRepository(database, clock),
      ...{ tokens: new RandomTokenGenerator(), ids: new RandomUuidGenerator() },
      ...{ clock, timers: new NodeTimers(), logger, ways, baseUrl },
    }),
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
  readonly createMailboxTester: (
    needs: Pick<GatewayNeeds, 'mailServers' | 'logger'>,
  ) => MailboxTester;
  /** What gives the texts of mails, for the look for replies only. */
  readonly createReplyReader: (
    needs: Pick<GatewayNeeds, 'mailServers' | 'logger'>,
  ) => Pick<ReplyTextReader, 'read'>;
  /** The check that goes before each job. It fails with an `UpstreamError`, and starts nothing. */
  readonly checkUpstream: () => Promise<void>;
}

/** Both only sign in and leave. Neither can send a letter or give a mail. */
export interface MailboxTester {
  readonly mailCheck: MailCheck;
  readonly reader: Pick<ReplyTextReader, 'signIn'>;
}

/** The folders on the disk, and upstream in its sandbox. */
export function jobAdaptersFor(config: AppConfig): JobAdapters {
  const { inheritedByJobs: inherited, mailCertificates } = config;
  // Only when it is needed: it reads DATABASE_URL, and a start says first that it opens the database.
  const upstreamHere = (): SandboxedUpstream => ({
    python: config.jobPython,
    packageFolder: config.upstreamFolder,
    ownPorts: ownPorts(config),
    acceptWeaker: config.jobIsolation === 'weaker',
  });
  /** The same for everything that talks to a mail server beside upstream. */
  const mailPrograms = (mailServers: MailServerCheck) => ({
    upstream: upstreamHere(),
    inherited,
    certificates: mailCertificates,
    temporaryFolder: resolve(tmpdir()),
    mailServers,
  });
  // The version that is checked is the one that runs, because both look into the same folder.
  const installedHere = () => new PackageFolderVersionReader(config.upstreamFolder);
  return {
    checkUpstream: async () => checkInstalledVersion(installedHere()),
    createMailboxTester: ({ mailServers, logger }) => {
      const programs = mailPrograms(mailServers);
      const reader = new SubprocessReplyTextReader({ ...programs, logger });
      return {
        mailCheck: new SubprocessMailCheck(programs),
        // The type alone would leave the method that reads mail there.
        reader: { signIn: (...given) => reader.signIn(...given) },
      };
    },
    createReplyReader: ({ mailServers, logger }) => {
      const reader = new SubprocessReplyTextReader({ ...mailPrograms(mailServers), logger });
      return { read: (...given) => reader.read(...given) };
    },
    createFolders: (people) =>
      new DiskPersonFolders({ dataRoot: config.dataRoot, people, userId: process.geteuid?.() }),
    createGateway: ({ folders, logger, mailServers, people, runs, timers }) => {
      const upstream = upstreamHere();
      const gateway = new SubprocessUpstreamGateway({
        folders,
        client: new UpstreamMcpClient({ command: upstreamMcpCommand(upstream), logger }),
        inherited,
        runs,
        logger,
        mailCertificates,
        mailServers,
        mailCheck: new SubprocessMailCheck(mailPrograms(mailServers)),
        people,
        timers,
      });
      return onlyForServer(new VersionCheckedGateway(gateway, installedHere()));
    },
  };
}

/** A job may connect to none of them. */
function ownPorts({ databaseUrl, port }: AppConfig): readonly number[] {
  const ofDatabase = databasePort(databaseUrl);
  return ofDatabase === undefined ? [port] : [port, ofDatabase];
}

export interface WorkerNeeds extends Omit<JobAdapters, 'createFolders' | 'checkUpstream'> {
  /** The same ones as in `Adapters`. */
  readonly folders: PersonFolders;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  /** `access`, `largeRecords`, `lettersSoFar`, `mailServers` and `secretBox` are the ones of the `Container`. */
  readonly access: AccessService;
  readonly largeRecords: LargeRecords;
  readonly lettersSoFar: LettersSoFar;
  readonly secretBox: SecretBox;
  readonly mailServers: MailServerCheck;
  /** `Container.unclearMail`. */
  readonly unclearMail: UnclearMail;
  /** `Container.notifyChannels`. */
  readonly notifyChannels: readonly NotifyChannel[];
  /** `AppConfig.baseUrl`, for the link in a message. */
  readonly baseUrl: string;
  readonly daily: DailyLimit;
  readonly repositories: Repositories;
}

export interface JobParts {
  readonly worker: Worker;
  /** For the daily look. The same one as for the jobs, because it remembers what it has logged. */
  readonly keeper: Pick<ReplyKeeper, 'removeOld'>;
  /** For the overview of a person. It uses the check that guards the jobs. */
  readonly holdOf: HoldOf;
  /** For the page of a send that is on. It only reads. */
  readonly wentSoFar: WentSoFar;
  /** For the page of an admin. It uses the check that guards the jobs. */
  readonly onHold: PeopleOnHold;
  /** Brings messages to the channels outside the app. Stop it after the jobs, and before the database closes. */
  readonly outside: OutsideMessages;
}

/**
 * What runs the jobs. There is one of each part for the whole process: `RecordCheck` remembers what is in
 * the log, and it and the gateway have to talk about the same `RunRecords`.
 */
export function composeWorker(needs: WorkerNeeds): JobParts {
  const { access, clock, folders, ids, lettersSoFar, logger, mailServers, repositories, timers } =
    needs;
  const { auditRepository: audit, credentialRepository, folderDetails, people } = repositories;
  const { accountRepository: accounts, requests, sendings } = repositories;
  const runs = new RunRecords();
  // One for all jobs, because it remembers what it has logged.
  const reader = new CredentialReader(credentialRepository, needs.secretBox, logger);
  // One for both that tell people something, because it remembers which channel does not work.
  const outside = new OutsideMessages({
    ...{ access, accounts, clock, logger, timers, baseUrl: needs.baseUrl },
    channels: repositories.channels,
    plugins: needs.notifyChannels,
    secrets: reader,
  });
  const holds = new HoldMessages({
    repository: repositories.events,
    outside,
    clock,
    ids,
    logger,
  });
  const gateway = needs.createGateway({ folders, people, runs, mailServers, logger, timers });
  const readModel = new RequestReadModel({
    gateway,
    repository: requests,
    sendings,
    jobs: repositories.jobRepository,
    clock,
    logger,
  });
  const check = new RecordCheck({
    gateway,
    repository: requests,
    readModel,
    jobs: repositories.openJobs,
    holds,
    clock,
    ids,
    runs,
    folderDetails,
    logger,
  });
  const events = new Events({
    repository: repositories.events,
    access,
    outside,
    clock,
    ids,
    logger,
  });
  const mailboxTests = composeMailboxTests(needs, reader);
  const upToDate = new UpToDate({
    readModel,
    repository: requests,
    events,
    mailboxes: mailboxTests,
    ids,
    timers,
    logger,
  });
  const hash = new NodeTextHash();
  const remindersWait = new RemindersWait({
    looks: repositories.looks,
    mailboxes: credentialRepository,
  });
  const keptBackReminders = new KeptBackReminders({ repository: requests, logger });
  const places = new KnownPlaces(JURISDICTION_EXPORT);
  const mailboxes = new CredentialStore(credentialRepository, needs.secretBox, ids);
  const questions = new OpenQuestions({ sendings, readModel, logger });
  const keeper = new ReplyKeeper({ repository: repositories.replies, clock, ids, logger });
  const sending = withoutReadingMail(gateway);
  const afterJobs = new AfterJobs({ upToDate, repository: requests, timers });
  // `AfterJobs` is around the questions: the look at the record that they take tells nobody what is new.
  // Both are inside the check, so that the person is still held, and only a folder that was checked is read.
  const pastedAnswers = new PastedAnswers({
    ...{ answers: repositories.pastedAnswers, gateway: onlyAnswering(gateway), keeper },
    ...{ replies: repositories.replies, logger },
  });
  const waitingForms = new ListWaitingForms({
    ...{ gateway: onlyListing(gateway), forms: repositories.waitingForms, hash, logger },
  });
  // What became of an older pasted answer is noted before anything can add another reply, and the forms are
  // listed at the end, when nothing changes them any more.
  const listing = (own: JobHandlers) => waitingForms.around(pastedAnswers.around(own));
  const handlers = afterJobs.around(
    questions.guard(
      listing({
        ...createWritingHandlers({
          ...{ people, folderDetails, questions, remindersWait, lettersSoFar, logger },
          ...{ keptBackReminders, clock },
          mayRemind: new MayRemind({
            looks: repositories.looks,
            mailboxes,
            clock,
          }),
          gateway: onlyWriting(gateway),
        }),
        send_approved: new SendApproved({
          ...{ access, clock, folderDetails, gateway: sending, hash, ids, logger },
          ...{ keptBackReminders, people, remindersWait, requests, sendings },
          mailboxes: new StoredMailboxes(credentialRepository, reader, hash),
          daily: needs.daily,
        }),
        act: new ActOnLetters({
          answers: pastedAnswers,
          ...{ access, audit, gateway: sending, hash, ids, logger, requests, sendings },
        }),
        read_replies: new ReadReplies({
          ...{ people, keeper, clock, logger, looks: repositories.looks },
          mailboxes: new StoredMailboxesToLookInto(credentialRepository, reader, hash),
          gateway: onlyReading(gateway),
          reader: needs.createReplyReader({ mailServers, logger }),
          unclearMail: needs.unclearMail,
        }),
      }),
    ),
  );
  const guarded = check.guard(
    // Around all that, so that the number stays until the list of the requests has the letters.
    // Around that too, and it changes nothing in how a job goes or ends.
    needs.largeRecords.around(lettersSoFar.around(handlers)),
    pastedAnswers.forgetWith(repositories.jobRepository),
  );
  const scheduler = new Scheduler({
    repository: repositories.schedule,
    ...{ access, people, check, sendings, clock, timers, ids, logger },
    mailboxes,
    hasLetters: (place) => places.of({ place })?.hasLetters === true,
    timeZone: needs.daily.timeZone,
  });
  const worker = new Worker({
    scheduler,
    folders,
    newFolders: new NewPersonFolders(people, folders, logger),
    pastedAnswers,
    // The queue has to be the guarded one too. With the plain one, nobody gets a second job.
    runner: new JobRunner({
      ...guarded,
      // Outside of all that, because a test of a mailbox does not touch the folder and changes no request. So
      // somebody whose jobs are stopped can still connect a mailbox.
      handlers: { ...guarded.handlers, test_mailbox: mailboxTests },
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
  const { events: holdEvents } = repositories;
  const onHold = new PeopleOnHold({ check, people, folders, holds: holdEvents });
  const holdOf: HoldOf = async (personId) => {
    const why = await check.problemOf(personId);
    if (why === undefined) return undefined;
    // There is one only when a message about it was saved for the admins.
    const told = await holdEvents.holdOf(personId);
    return { why, since: told?.since.toISOString(), adminsWereTold: told !== undefined };
  };
  const wentSoFar: WentSoFar = async (personId, letters) =>
    settledBy(await gateway.readRecord(personId), letters).filter(({ state }) => state === 'went');
  return { worker, keeper, holdOf, wentSoFar, onHold, outside };
}

function composeMailboxTests(
  { clock, createMailboxTester, ids, logger, mailServers, repositories, secretBox }: WorkerNeeds,
  credentials: CredentialReader,
): MailboxTests {
  const { credentialRepository, people } = repositories;
  return new MailboxTests({
    ...createMailboxTester({ mailServers, logger }),
    ...{ people, credentials, clock, logger },
    store: new CredentialStore(credentialRepository, secretBox, ids),
  });
}

/** Keeps the place of each person as the pinned removal tool has it. For every start. */
export const composePlacesInUse = (people: PersonRepository, logger: Logger): PlacesInUse =>
  new PlacesInUse(people, placeInUse, logger);

/** What the app does by itself once a day. `keeper` is the one of the jobs. */
export function composeDailyLook(
  { config, largeRecords, links, logger, sessions, timers }: Container,
  audit: AuditRepository,
  keeper: JobParts['keeper'],
): DailyLook {
  const { auditKeptForDays } = config;
  return new DailyLook({
    cleanUps: cleanUpsFor({ sessions, links, replies: keeper, audit, auditKeptForDays, logger }),
    looks: [{ what: 'The sizes of the records of the people', look: () => largeRecords.look() }],
    timers,
    logger,
  });
}

/** `worker` and `folders` are the ones of the jobs. */
export function composeStartCheck(
  { config, ids, largeRecords, logger, secretBox, signInService, timers }: Container,
  needs: Pick<JobAdapters, 'checkUpstream'> & {
    readonly folders: PersonFolders;
    readonly worker: Pick<Worker, 'hasSetUp'>;
    readonly repositories: Pick<Repositories, 'credentialRepository' | 'people'>;
    readonly findJobLimits: (settings: JobSettings) => Promise<JobLimits>;
  },
): StartCheck {
  const { checkUpstream, findJobLimits, folders, repositories, worker } = needs;
  const { credentialRepository, people } = repositories;
  const { service } = config;
  return new StartCheck({
    ...{ checkUpstream, config, folders, largeRecords, logger, people, timers, worker },
    mailboxes: new CredentialStore(credentialRepository, secretBox, ids),
    findJobLimits: () => findJobLimits(config),
    lookAtService: service && signInService && (() => lookAtService(signInService, service)),
  });
}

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
