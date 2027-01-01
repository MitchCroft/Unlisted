import type { Secret } from '../../credentials/secret.js';
import type { ServiceOutcome } from '../../http/signing-in.js';
import type { AccountId } from '../../ids.js';
import { Allowance } from '../../limits/allowance.js';
import {
  ServiceSignInError,
  type ExternalIdentity,
  type ServiceAnswer,
  type ServiceAuthProvider,
  type ServiceSignInProblem,
  type StartedLogin,
} from '../../ports/auth-provider.js';
import type { Logger } from '../../ports/logger.js';
import type { Timers } from '../../ports/timers.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import type { ProblemCode } from '../../problems/problems.js';
import { OnceAnHour } from '../once-an-hour.js';
import type { Sessions } from '../sessions.js';
import { visitorOf } from '../visitor.js';
import type { ServiceRefusal } from './decide-account.js';
import { ForAWhile } from './for-a-while.js';
import type { RefreshTokens } from './refresh-tokens.js';
import type { ServiceAccounts } from './service-accounts.js';

/** So many logins at once can one visitor begin, and then one more each time a part of the time has passed. */
export const LOGINS = { perVisitor: 30, inMs: 15 * 60_000 } as const;
/**
 * So often can one person of the service be told that there is no account for them. The address there is
 * what they typed, with some services. So without a limit, one person could find out who has an account.
 */
export const TRIES_WITHOUT_ACCOUNT = { tries: 5, inMs: 60 * 60_000 } as const;

export type Begun =
  | ({ readonly ok: true } & StartedLogin)
  | { readonly ok: false; readonly reason: 'wait'; readonly seconds: number }
  /** Something is wrong with the service or the settings. The log says what. */
  | { readonly ok: false; readonly reason: 'not-possible' };

/** What a browser brings back, and what is known about it. */
export interface Returned extends ServiceAnswer {
  /** The IP address of the visitor, as in `TypedLogin`. */
  readonly from: string | undefined;
  /** The token of the session that the browser has now. A sign-in that works takes its place. */
  readonly session: Secret | undefined;
}

/**
 * Somebody whom the service has just proven, and who is to be connected with an account once its password is
 * there. Until then, nothing is stored.
 */
export type WaitingPerson = { readonly who: ExternalIdentity } & (
  | {
      readonly of: 'sign-in';
      /** The account that they were disconnected from. Without it, the one that has their address. */
      readonly disconnectedFrom: AccountId | undefined;
      /** For the session that begins after the password. Undefined when the service gave none. */
      readonly refreshToken: Secret | undefined;
      /** When the service proved it, in the time of `Timers`. */
      readonly since: number;
    }
  /** Somebody who is signed in wanted to connect this account of theirs. */
  | { readonly of: 'account'; readonly accountId: AccountId }
);

export type ServiceSignInResult =
  | {
      readonly ok: true;
      /** For the cookie of the browser, and nothing else. */
      readonly token: Secret;
      /** Whether they became an admin just now. */
      readonly isNewAdmin: boolean;
    }
  /**
   * Nobody is signed in yet. The service refuses a login that asks for a refresh token, so another one without
   * has begun, and the browser goes there at once. That happens once at most.
   */
  | { readonly ok: false; readonly outcome: 'begin-again'; readonly begun: StartedLogin }
  | {
      readonly ok: false;
      /** With `connect`, the login was for connecting an account. It worked, and nothing was done yet. */
      readonly outcome: ServiceOutcome | 'connect';
      /** For a cookie of this browser, and nothing else: the key of the person who waits, if one does. */
      readonly waiting?: Secret;
    };

export interface ServiceSignInParts {
  readonly provider: ServiceAuthProvider;
  readonly accounts: Pick<ServiceAccounts, 'accountFor' | 'isUsable'>;
  readonly sessions: Pick<Sessions, 'prepare'>;
  readonly tokens: Pick<TokenGenerator, 'newToken'>;
  /** The same one as that of `ServiceConnections`. */
  readonly waiting: ForAWhile<WaitingPerson>;
  readonly refreshTokens: Pick<RefreshTokens, 'sealInto'>;
  readonly logger: Logger;
  readonly timers: Pick<Timers, 'now' | 'after'>;
}

/** Whoever reads the page cannot do anything about the first three, so it does not tell them apart. */
const REFUSED: Readonly<Record<ServiceRefusal, ServiceOutcome>> = {
  'no-access': 'no-access',
  'groups-missing': 'no-access',
  'account-not-active': 'no-access',
  'no-account': 'no-account',
  'domain-not-allowed': 'no-account',
  'address-not-confirmed': 'no-account',
  'address-has-account': 'address-taken',
  'was-disconnected': 'disconnected',
  'address-unusable': 'not-possible',
  'subject-unusable': 'not-possible',
};

/** Each of these says something about an address. */
const SAYS_WHO_HAS_ACCOUNT: ReadonlySet<ServiceOutcome> = new Set(['no-account', 'address-taken']);

const UNREACHED = 'The sign-in service cannot be reached, or does not answer';
const NOT_ALLOWED = 'Unlisted may not connect to an address of the sign-in service';
const UNUSABLE = 'An answer of the sign-in service cannot be used, so nobody was signed in';
const NOT_FINISHED =
  'Somebody came back from the sign-in service, and the login could not be finished';
const PROBLEMS: Readonly<Record<ServiceSignInProblem, readonly [ProblemCode, string]>> = {
  'not-reached': ['SIGNIN-07', UNREACHED],
  'no-answer': ['SIGNIN-07', UNREACHED],
  'address-not-allowed': ['SIGNIN-08', NOT_ALLOWED],
  'not-encrypted': ['SIGNIN-08', NOT_ALLOWED],
  'another-issuer': [
    'SIGNIN-09',
    'The sign-in service calls itself by another address than the one in OIDC_ISSUER',
  ],
  'client-refused': [
    'SIGNIN-10',
    'The sign-in service does not accept the client id or the secret of Unlisted',
  ],
  'nothing-in-common': [
    'SIGNIN-10',
    'The sign-in service takes the secret of Unlisted in no way that Unlisted knows',
  ],
  redirected: ['SIGNIN-11', UNUSABLE],
  'answer-too-large': ['SIGNIN-11', UNUSABLE],
  'answer-unusable': ['SIGNIN-11', UNUSABLE],
  'another-service': ['SIGNIN-11', UNUSABLE],
  'code-refused': ['SIGNIN-11', UNUSABLE],
  'proof-not-signed': ['SIGNIN-11', UNUSABLE],
  'proof-algorithm': ['SIGNIN-11', UNUSABLE],
  'proof-time': ['SIGNIN-11', UNUSABLE],
  'proof-audience': ['SIGNIN-11', UNUSABLE],
  'proof-issuer': ['SIGNIN-11', UNUSABLE],
  'proof-login': ['SIGNIN-11', UNUSABLE],
  'another-person': ['SIGNIN-11', UNUSABLE],
  'no-email': ['SIGNIN-11', UNUSABLE],
  'claim-unusable': ['SIGNIN-11', UNUSABLE],
  'refresh-not-given': [
    'SIGNIN-14',
    'The sign-in service refused a login that asked for a refresh token, so the browser goes there once more ' +
      'without that',
  ],
  'refresh-refused': ['SIGNIN-15', 'The sign-in service does not vouch for somebody any more'],
  'refresh-not-allowed': ['SIGNIN-15', 'The sign-in service does not let Unlisted ask it again'],
  denied: ['SIGNIN-12', 'The sign-in service did not let somebody through to Unlisted'],
  'service-refused': ['SIGNIN-12', 'The sign-in service refused what Unlisted asked for'],
  'login-unknown': ['SIGNIN-13', NOT_FINISHED],
  'another-login': ['SIGNIN-13', NOT_FINISHED],
};

const WITHOUT_REFRESH_TOKEN = [
  'The sign-in service gives Unlisted no refresh token. So a change of somebody’s groups there counts only ' +
    'when they sign in again, which they have to after 8 hours at most. This is logged once an hour at most',
  { problemCode: 'SIGNIN-14' satisfies ProblemCode },
] as const;

/** The code under which the troubleshooting page has what to do. */
export const problemCodeOfService = (problem: ServiceSignInProblem): ProblemCode =>
  PROBLEMS[problem][0];

/**
 * Signing in through the sign-in service, from the button to the session. What goes wrong is in the log for
 * whoever runs the app. Whoever signs in gets to know only what they can do next.
 */
export class ServiceSignIn {
  private readonly perVisitor = new Allowance(LOGINS.perVisitor, LOGINS.inMs);
  private readonly withoutAccount = new Allowance(
    TRIES_WITHOUT_ACCOUNT.tries,
    TRIES_WITHOUT_ACCOUNT.inMs,
  );
  private readonly told = new Map<string, OnceAnHour>();
  /** The logins that are for connecting an account, by what the browser has of them. */
  private readonly connecting: ForAWhile<AccountId>;
  private readonly withoutRefresh: OnceAnHour;

  constructor(private readonly parts: ServiceSignInParts) {
    this.connecting = new ForAWhile(parts.timers);
    this.withoutRefresh = new OnceAnHour(parts.timers);
  }

  /**
   * `from` is as in `TypedLogin`. With `connects`, it is for the account of somebody who is signed in. What
   * it is for stays here, so that nobody can finish it as something else.
   */
  async begin(from: string | undefined, connects?: AccountId): Promise<Begun> {
    const now = this.parts.timers.now();
    const visitor = visitorOf(from) ?? 'unknown';
    const waitMs = this.perVisitor.waitFor(visitor, now);
    if (waitMs > 0) return { ok: false, reason: 'wait', seconds: Math.ceil(waitMs / 1000) };
    // Also counts when it fails: each can make the app ask the service.
    this.perVisitor.take(visitor, now);
    try {
      const { provider } = this.parts;
      if (connects === undefined) return { ok: true, ...(await provider.startLogin()) };
      // So that it is not whoever was at the service last in this browser. No session begins with it, so there
      // is nobody to ask about later.
      const begun = await provider.startLogin({ fresh: true, withoutRefresh: true });
      this.connecting.keep(begun.login, connects);
      return { ok: true, ...begun };
    } catch (error) {
      this.log(error);
      return { ok: false, reason: 'not-possible' };
    }
  }

  async finish({ login, returned, from, session }: Returned): Promise<ServiceSignInResult> {
    const { provider, accounts, sessions, refreshTokens, timers } = this.parts;
    const connects = this.connecting.find(login);
    if (login !== undefined) this.connecting.forget(login);
    let finished;
    try {
      finished = await provider.completeLogin({ login, returned });
    } catch (error) {
      // What the service has said can be about something else, so it is in the log in any case.
      const problem = this.log(error);
      // For an account that they are in already, the next login would be the wrong one: it signs somebody in.
      if (problem === 'refresh-not-given' && connects === undefined) {
        return await this.beginWithoutRefresh();
      }
      return { ok: false, outcome: outcomeOf(problem) };
    }
    const { who, refreshToken } = finished;
    const { subject } = who;
    if (connects !== undefined) {
      if (!accounts.isUsable(who)) return { ok: false, outcome: 'not-possible' };
      this.perVisitor.giveBack(visitorOf(from) ?? 'unknown');
      return {
        ok: false,
        outcome: 'connect',
        waiting: this.letWait({ who, of: 'account', accountId: connects }),
      };
    }
    const now = timers.now();
    if (this.withoutAccount.waitFor(subject, now) > 0) return { ok: false, outcome: 'wait' };
    // Before the answer is known, so that many at the same moment do not get through.
    this.withoutAccount.take(subject, now);

    const { token, of } = sessions.prepare('service', session);
    let isNewAdmin = false;
    let outcome: ServiceOutcome | undefined = 'not-possible';
    let disconnectedFrom: AccountId | undefined;
    try {
      const result = await accounts.accountFor(who, (accountId, becomesAdmin) => {
        isNewAdmin = becomesAdmin;
        return refreshTokens.sealInto(of(accountId), { token: refreshToken, subject });
      });
      outcome = result.ok ? undefined : REFUSED[result.reason];
      if (!result.ok) ({ disconnectedFrom } = result);
    } finally {
      if (outcome === undefined || !SAYS_WHO_HAS_ACCOUNT.has(outcome)) {
        this.withoutAccount.giveBack(subject);
      }
    }
    if (outcome === 'address-taken' || outcome === 'disconnected') {
      this.noteRefreshToken(refreshToken);
      const more = { disconnectedFrom, refreshToken, since: now };
      return { ok: false, outcome, waiting: this.letWait({ who, of: 'sign-in', ...more }) };
    }
    if (outcome !== undefined) return { ok: false, outcome };
    this.perVisitor.giveBack(visitorOf(from) ?? 'unknown');
    this.noteRefreshToken(refreshToken);
    return { ok: true, token, isNewAdmin };
  }

  /** Somebody is connected with an account now. From then on no answer tells them who else has one. */
  hasAccountNow({ subject }: ExternalIdentity): void {
    this.withoutAccount.forget(subject);
  }

  private noteRefreshToken(given: Secret | undefined): void {
    if (given !== undefined) return;
    this.withoutRefresh.run(() => {
      this.parts.logger.warn(...WITHOUT_REFRESH_TOKEN);
    });
  }

  private letWait(person: WaitingPerson): Secret {
    const key = this.parts.tokens.newToken();
    this.parts.waiting.keep(key, person);
    return key;
  }

  /** It does not count for the visitor again: each login that they began can bring about one of these. */
  private async beginWithoutRefresh(): Promise<ServiceSignInResult> {
    try {
      const begun = await this.parts.provider.startLogin({ withoutRefresh: true });
      return { ok: false, outcome: 'begin-again', begun };
    } catch (error) {
      return { ok: false, outcome: outcomeOf(this.log(error)) };
    }
  }

  /** Throws what is not about the service. */
  private log(error: unknown): ServiceSignInProblem {
    if (!(error instanceof ServiceSignInError)) throw error;
    const { problem, code, namedIssuer } = error;
    const [problemCode, message] = PROBLEMS[problem];
    // Each code of its own, so that one does not hide another one. They are from a fixed list.
    const key = `${problem} ${code ?? ''}`;
    const once = this.told.get(key) ?? new OnceAnHour(this.parts.timers);
    this.told.set(key, once);
    once.run(() => {
      this.parts.logger.warn(`${message}. This is logged once an hour at most`, {
        problemCode,
        problem,
        ...(code === undefined ? {} : { code }),
        ...(namedIssuer === undefined ? {} : { namedIssuer }),
      });
    });
    return problem;
  }
}

function outcomeOf(problem: ServiceSignInProblem): ServiceOutcome {
  if (problem === 'denied') return 'denied';
  return problem === 'login-unknown' || problem === 'another-login' ? 'again' : 'not-possible';
}
