import {
  Accounts,
  DEFAULT_SESSION_LIMITS,
  FailedSignIns,
  FirstAdmin,
  FirstPassword,
  ForAWhile,
  OwnPassword,
  PasswordSignIn,
  RefreshTokens,
  Secret,
  ServiceAccounts,
  ServiceConnections,
  ServiceSessions,
  ServiceSignIn,
  ServiceSignOut,
  SignOutProofs,
  Sessions,
  SignInLimits,
  asAccountId,
  neverChanged,
} from '@unlisted/core';
import type {
  AccountId,
  AccountRole,
  LinkChange,
  LinkRefusal,
  NewAuditEntry,
  NewLogin,
  ServiceAuthProvider,
  ServiceRules,
  ServiceSessionsParts,
  SessionLimits,
  SignInResult,
  SignedInAnew,
  VouchesForSessions,
  WaitingPerson,
  WaysToSignIn,
} from '@unlisted/core';
import { FakeAuditRepository } from '../fake-audit-repository.js';
import { FakeClock } from '../fake-clock.js';
import { FakeTimers } from '../fake-timers.js';
import { TestBox } from '../mailbox-world.js';
import { FakeServiceAuthProvider, SERVICE } from '../oidc/fake-service-auth-provider.js';
import { RecordingLogger } from '../recording-logger.js';
import {
  FakeAccountData,
  FakeAccountRepository,
  FakeServiceAccountRepository,
  FakeSessionRepository,
} from './fake-account-repository.js';
import { FakeKnownBrowsers } from './fake-known-browsers.js';
import { FakeLinkRepository } from './fake-link-repository.js';
import { FakePasswordHasher } from './fake-password-hasher.js';
import { FakeTokenGenerator } from './fake-token-generator.js';
import { SequentialAppIds } from './sequential-app-ids.js';

/** Keeps what it was given, because the trail lists only entries about a person. */
export class RecordingAudit extends FakeAuditRepository {
  readonly written: NewAuditEntry[] = [];
  /** While this is set, nothing can be written. */
  failure: Error | undefined;

  override async add(entry: NewAuditEntry): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    await super.add(entry);
    this.written.push(entry);
  }
}

/** All parts of accounts and signing in, put together as the app does it, with fakes around them. */
export class SignInSetup {
  /** The password of each account that `addAccount` adds. */
  readonly password = 'marker horse battery staple';
  /** Somebody who may change accounts. */
  readonly admin = {
    accountId: asAccountId('5d0f3c1e-2b7a-4e96-8c41-a9b8c7d6e5f4'),
    role: 'admin',
  } as const;

  readonly clock = new FakeClock();
  readonly timers = new FakeTimers();
  readonly logger = new RecordingLogger();
  readonly ids = new SequentialAppIds();
  readonly data = new FakeAccountData(this.clock);
  readonly accountRepository = new FakeAccountRepository(this.data);
  readonly sessionRepository = new FakeSessionRepository(this.data);
  readonly serviceAccountRepository = new FakeServiceAccountRepository(this.data);
  /** Of an app in which nothing uses a link yet. */
  readonly linkRepository = new FakeLinkRepository<LinkChange, LinkRefusal>(
    this.data,
    (_, change) => neverChanged(change),
  );
  readonly hasher = new FakePasswordHasher();
  readonly tokens = new FakeTokenGenerator();
  readonly browsers = new FakeKnownBrowsers(this.clock);
  readonly audit = new RecordingAudit(this.clock);
  readonly service = new FakeServiceAuthProvider();
  readonly refreshTokens = new RefreshTokens(new TestBox(), SERVICE);

  readonly limits = new SignInLimits(this.timers);
  readonly failed = new FailedSignIns(this);
  /** Of an app in which a service can be asked again. Without other rules, everybody may stay. */
  readonly serviceSessions = this.serviceSessionsWith();
  readonly sessions = this.sessionsWith(DEFAULT_SESSION_LIMITS);
  readonly accounts = this.accountsWith({ password: true, service: undefined });
  readonly provider = this.providerWith(this.limits);
  readonly firstAdmin = this.firstAdminWith({ password: true, service: undefined });

  constructor() {
    this.data.adminFromOutside = this.admin.accountId;
  }

  /** The same accounts when these are the ways to sign in, and when the group of a service names the admins. */
  accountsWith(ways: WaysToSignIn, deciding?: string): Accounts {
    const { accountRepository: repository, hasher, ids } = this;
    return new Accounts({ repository, hasher, ids, ways, deciding });
  }

  /** Signing in after a restart, which forgets all tries. */
  restarted(): PasswordSignIn {
    return this.providerWith(new SignInLimits(this.timers));
  }

  /** The same setup when these are the ways to sign in. */
  firstAdminWith(ways: WaysToSignIn): FirstAdmin {
    const { accounts, tokens, timers, logger } = this;
    return new FirstAdmin({ accounts, tokens, timers, logger, ways });
  }

  /** Who gets in from the made-up service. Without other rules, everybody does. */
  serviceAccountsWith(
    rules: Partial<ServiceRules> = {},
    ways: WaysToSignIn = { password: true, service: SERVICE },
  ): ServiceAccounts {
    const { serviceAccountRepository: repository, ids, failed, logger, timers } = this;
    return new ServiceAccounts({
      ...{ repository, ids, failed, logger, timers },
      ways: { ...ways, service: SERVICE },
      rules: { automaticAccounts: true, ...rules },
    });
  }

  /** Signing in through this service, and what somebody who is signed in does with it. */
  serviceWith(
    provider: ServiceAuthProvider,
    rules: Partial<ServiceRules> = {},
    ways: WaysToSignIn = { password: true, service: SERVICE },
  ): {
    readonly signIn: ServiceSignIn;
    readonly connections: ServiceConnections;
    readonly firstPassword: FirstPassword;
    readonly signOut: ServiceSignOut;
    readonly proofs: SignOutProofs;
  } {
    const { sessions, tokens, hasher, browsers, limits, failed, logger, timers } = this;
    const { accountRepository, refreshTokens } = this;
    const service = this.serviceAccountsWith(rules, ways);
    const waiting = new ForAWhile<WaitingPerson>(timers);
    const signedInAnew = new ForAWhile<SignedInAnew>(timers);
    const proofs = new SignOutProofs({ sessions, tokens, timers, logger });
    const signOut = new ServiceSignOut({ provider, proofs, timers, logger });
    const signIn = new ServiceSignIn({
      ...{ provider, accounts: service, sessions, refreshTokens, tokens, logger, timers },
      ...{ waiting, signedInAnew, proofs },
    });
    return {
      ...{ signIn, signOut, proofs },
      connections: new ServiceConnections({
        ...{ accounts: accountRepository, service, sessions, refreshTokens, waiting, ways },
        ...{ tokens, proofs },
        ...{ signIn, hasher, browsers, limits, failed, logger, timers },
      }),
      firstPassword: new FirstPassword({
        ...{ service, signedInAnew, sessions, hasher, timers, tokens, ways },
      }),
    };
  }

  /** Who stays in from the made-up service, which is asked again after 15 minutes. */
  serviceSessionsWith(
    rules: Partial<ServiceRules> = {},
    parts: Partial<ServiceSessionsParts> = {},
  ): ServiceSessions {
    const { service: provider, sessionRepository: repository } = this;
    const { refreshTokens, clock, timers, logger } = this;
    return new ServiceSessions({
      ...{ provider, repository, refreshTokens, clock, timers, logger },
      accounts: this.serviceAccountsWith(rules),
      askAgainAfterMs: 15 * 60_000,
      ...parts,
    });
  }

  /** Changing the own password when these are the ways to sign in. */
  ownPasswordWith(ways: WaysToSignIn = { password: true, service: SERVICE }): OwnPassword {
    const { accountRepository: accounts, sessions, hasher, browsers, limits, failed } = this;
    const { logger, timers, ids } = this;
    return new OwnPassword({
      ...{ accounts, sessions, hasher, browsers, limits, failed, logger, timers, ids, ways },
    });
  }

  /** What somebody types to get an account with this address. */
  typed(email: string): NewLogin {
    return { displayName: 'Ann Example', email, password: new Secret(this.password) };
  }

  /** The same sessions with other limits, or when these are the ways to sign in. */
  sessionsWith(
    limits: SessionLimits,
    ways: WaysToSignIn = { password: true, service: SERVICE },
    service: VouchesForSessions = this.serviceSessions,
  ): Sessions {
    const { sessionRepository: repository, tokens, ids, clock, logger } = this;
    return new Sessions({ repository, tokens, ids, clock, logger, limits, ways, service });
  }

  /** An account that signs in with this address. */
  async addAccount(email: string, role: AccountRole = 'user'): Promise<AccountId> {
    const added = await this.accounts.add(this.admin, this.typed(email), role);
    if (!added.ok) throw new Error('The account was not added');
    return added.accountId;
  }

  signIn(
    email: string,
    password: string = this.password,
    from: string | undefined = '192.0.2.1',
    browser?: Secret,
    session?: Secret,
  ): Promise<SignInResult> {
    return this.provider.signIn({ email, password: new Secret(password), from, browser, session });
  }

  private providerWith(limits: SignInLimits): PasswordSignIn {
    const {
      accountRepository: accounts,
      sessions,
      hasher,
      browsers,
      failed,
      logger,
      timers,
    } = this;
    return new PasswordSignIn({
      accounts,
      sessions,
      hasher,
      browsers,
      limits,
      failed,
      logger,
      timers,
    });
  }
}
