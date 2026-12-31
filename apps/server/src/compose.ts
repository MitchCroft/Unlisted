import { randomUUID } from 'node:crypto';
import {
  Argon2PasswordHasher,
  RandomTokenGenerator,
  SignedKnownBrowsers,
} from '@unlisted/auth-local';
import type {
  AccessRepository,
  AccountRepository,
  AllowedMailServers,
  AuditRepository,
  Clock,
  IdGenerator,
  KnownBrowsers,
  Logger,
  NameLookup,
  PasswordAuthProvider,
  PasswordHasher,
  SecretBox,
  SessionRepository,
  Timers,
  TokenGenerator,
  UpstreamGateway,
} from '@unlisted/core';
import {
  AccessService,
  Accounts,
  FailedSignIns,
  FirstAdmin,
  MailServerCheck,
  NO_MAIL_SERVER_ALLOWED,
  PasswordSignIn,
  Sessions,
  SignInLimits,
} from '@unlisted/core';
import {
  createAccountRepository,
  createAuditRepository,
  createSessionRepository,
  openDatabase,
  type DatabaseOptions,
} from '@unlisted/db';
import { checkSandbox } from '@unlisted/upstream-adapter';
import { SessionActorSource } from './auth/session-actor-source.js';
import { SignInCookies } from './auth/sign-in-cookies.js';
import { AesGcmSecretBox } from './infrastructure/aes-gcm-secret-box.js';
import { SystemNameLookup } from './infrastructure/system-name-lookup.js';
import type { AppConfig, JobIsolation } from './config.js';
import type { ActorSource } from './http/access/access-gate.js';
import { findJobLimits, type JobLimits } from './job-isolation/find-job-limits.js';
import { isKeyOpen } from './job-isolation/is-key-open.js';
import type { WebApp } from './web/read-web-app.js';

/** Everything the application needs, built once. Services receive these through constructors. */
export interface Container {
  readonly config: AppConfig;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly secretBox: SecretBox;
  readonly upstream: UpstreamGateway;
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
  /** Undefined when it was not built. */
  readonly webApp: WebApp | undefined;
}

/** What the app stores, as its services see it. */
export interface Repositories {
  readonly accessRepository: AccessRepository;
  readonly accountRepository: AccountRepository;
  readonly sessionRepository: SessionRepository;
  readonly auditRepository: AuditRepository;
}

/**
 * The ports the composition root cannot build on its own. Production wiring in main.ts supplies
 * real ones. Tests supply fakes, so nothing else in the app ever chooses an implementation.
 */
export interface Adapters extends Repositories {
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly upstream: UpstreamGateway;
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
  const { clock, timers, logger, ids, upstream, accountRepository } = adapters;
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
  return {
    config,
    clock,
    timers,
    logger,
    ids,
    secretBox: adapters.secretBox ?? new AesGcmSecretBox(config.masterKey),
    upstream,
    access: new AccessService(adapters.accessRepository),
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
    webApp: adapters.webApp,
  };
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
    close: () => database.close(),
  };
}

export interface OpenRepositories extends Repositories {
  readonly close: () => Promise<void>;
}

/** The Python that runs the jobs. It becomes a setting with the jobs themselves (#170). */
const PYTHON = '/usr/bin/python3';

/** What limits the jobs on this system, for the server at its start and for the check command. */
export function findJobLimitsHere(setting: JobIsolation): Promise<JobLimits> {
  return findJobLimits(setting, {
    check: (acceptWeaker) => checkSandbox({ python: PYTHON, acceptWeaker }),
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
