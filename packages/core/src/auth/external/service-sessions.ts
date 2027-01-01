import { SecretUnreadableError, type Secret } from '../../credentials/secret.js';
import { describeError } from '../../errors/describe-error.js';
import {
  ServiceSignInError,
  type AskedAgain,
  type ServiceAuthProvider,
  type ServiceSignInProblem,
} from '../../ports/auth-provider.js';
import type { Clock } from '../../ports/clock.js';
import type { Logger } from '../../ports/logger.js';
import type {
  SessionQuestion,
  SessionRepository,
  StoredSession,
} from '../../ports/session-repository.js';
import type { Timers } from '../../ports/timers.js';
import { problemCodeOf, type ProblemCode } from '../../problems/problems.js';
import { OnceAnHour } from '../once-an-hour.js';
import { CLOCKS_DIFFER_BY, type VouchesForSessions } from '../sessions.js';
import type { OpenedRefreshToken, RefreshTokens } from './refresh-tokens.js';
import type { ServiceAccounts } from './service-accounts.js';
import { problemCodeOfService } from './service-sign-in.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** In minutes: how old an answer of the service can get while it can be asked. */
export const ASK_AGAIN_MINUTES = { usual: 15, least: 1, most: 30 } as const;
/** So old can an answer get while the service does not give another one. */
export const WITHOUT_ANSWER_MS = HOUR;
/** So long does a session last that the service cannot be asked about, because it gave no refresh token. */
export const WITHOUT_REFRESH_TOKEN_MS = 8 * HOUR;

/** So long does a request wait for the service when it could go on without an answer. */
const SHORT_WAIT_MS = 3_000;
/** And when it could not. A question takes 10 seconds at most. */
const LONG_WAIT_MS = 12_000;
/**
 * After so long, a question whose answer is not stored counts as lost. It has to be longer than a question
 * takes. Authentik still takes a token that it has replaced for 30 seconds, so the next question can succeed.
 */
export const LOST_AFTER_MS = 20_000;
/** How often to look whether another process has an answer. */
const LOOK_EVERY_MS = 250;
/** How long a stop of the app waits for questions, so that their answers are still stored. */
const STOP_WAIT_MS = 1_000;
/** Of how many sessions the app remembers the age. It is only needed when somebody changes the clock. */
const MOST_REMEMBERED = 10_000;

/** With these, the service does not vouch for somebody any more. Every other word says nothing about them. */
const REFUSALS: ReadonlySet<ServiceSignInProblem> = new Set([
  'refresh-refused',
  'denied',
  'another-person',
]);

interface Remembered {
  /** The time of the answer that this is about. */
  readonly answeredAt: number;
  /** When that was, in the time of `Timers`. */
  readonly since: number;
  /** The time of a question of this process that has no answer. */
  unanswered?: number;
}

export interface ServiceSessionsParts {
  readonly provider: Pick<ServiceAuthProvider, 'askAgain'>;
  readonly accounts: Pick<ServiceAccounts, 'follow'>;
  readonly repository: Pick<
    SessionRepository,
    'find' | 'remove' | 'beginQuestion' | 'keepRefreshToken'
  >;
  readonly refreshTokens: RefreshTokens;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly logger: Logger;
  /** When a session is used and the last answer is at least so old, the service is asked again. */
  readonly askAgainAfterMs: number;
}

/**
 * Sessions of people who came through the sign-in service. The service is asked about them again while they
 * are signed in, so what changes there reaches them here: their groups, and whether they may come in at all.
 *
 * Only a session that is used is asked about, and only one question about it goes on at a time, whichever
 * process asks. That is written down before the service is asked, so that an end of the app in the middle
 * shows afterwards.
 */
export class ServiceSessions implements VouchesForSessions {
  /** The questions that go on, by the hash of the session. None of them fails. */
  private readonly questions = new Map<string, Promise<void>>();
  /** By the hash of the session, the oldest first. */
  private readonly remembered = new Map<string, Remembered>();
  private readonly told = new Map<string, OnceAnHour>();
  private isStopped = false;

  constructor(private readonly parts: ServiceSessionsParts) {
    const { askAgainAfterMs } = parts;
    if (!Number.isSafeInteger(askAgainAfterMs) || askAgainAfterMs <= 0) {
      throw new RangeError('The time between two questions has to be a whole number above 0');
    }
    if (askAgainAfterMs >= WITHOUT_ANSWER_MS) {
      throw new RangeError('Nobody could stay signed in for so long without an answer');
    }
  }

  async stillVouchedFor(
    session: StoredSession,
    readAgain: () => Promise<StoredSession | undefined>,
  ): Promise<StoredSession | undefined> {
    const age = this.ageOf(session);
    if (session.refreshToken === undefined) {
      if (age < longestWithoutToken(session)) return session;
      await this.parts.repository.remove(session.tokenHash);
      return undefined;
    }
    if (age < this.parts.askAgainAfterMs) return session;

    const needsAnswer = age >= WITHOUT_ANSWER_MS;
    const question = this.questionAbout(session, needsAnswer);
    // After a question without an answer, nobody waits for the next one who does not have to.
    if (!needsAnswer && session.askedAt !== undefined) return session;
    if (question !== undefined) {
      await this.waitFor(question, needsAnswer ? LONG_WAIT_MS : SHORT_WAIT_MS);
    }
    // What the service has said is stored by now, or there is nothing new. Something else can have changed
    // while this waited too.
    const now = await readAgain();
    return now !== undefined && this.mayGoOn(now) ? now : undefined;
  }

  /** Waits a moment for the questions that go on. Afterwards nothing uses the database any more. */
  async stop(): Promise<void> {
    await this.waitFor(Promise.all(this.questions.values()), STOP_WAIT_MS);
    this.isStopped = true;
  }

  private mayGoOn(session: StoredSession): boolean {
    const limit =
      session.refreshToken === undefined ? longestWithoutToken(session) : WITHOUT_ANSWER_MS;
    return this.ageOf(session) < limit;
  }

  /**
   * How old the last answer is. Nobody can make it younger by setting the clock back: as long as the app
   * runs, it measures the time itself. After a start it has to go by the clock. When the answer is then from a
   * time that has not come yet, nobody knows how old it is, so a new one is needed.
   */
  private ageOf({ tokenHash, startedAt, answeredAt = startedAt }: StoredSession): number {
    const at = answeredAt.getTime();
    const byClock = this.parts.clock.now().getTime() - at;
    const now = this.parts.timers.now();
    let known = this.remembered.get(tokenHash);
    if (known?.answeredAt !== at) {
      const age = byClock < -CLOCKS_DIFFER_BY ? Infinity : Math.max(byClock, 0);
      known = { answeredAt: at, since: now - age };
      this.remembered.delete(tokenHash);
      this.remembered.set(tokenHash, known);
      const [oldest] = this.remembered.keys();
      if (this.remembered.size > MOST_REMEMBERED && oldest !== undefined) {
        this.remembered.delete(oldest);
      }
    }
    return Math.max(byClock, now - known.since);
  }

  /** The question that goes on about this session, or a new one. Undefined when it is no use to ask now. */
  private questionAbout(session: StoredSession, needsAnswer: boolean): Promise<void> | undefined {
    const { tokenHash, askedAt } = session;
    const open = this.questions.get(tokenHash);
    if (open !== undefined) return open;
    if (this.isStopped) return undefined;
    if (this.isBeingAsked(session)) {
      // By another process. Or by this one a moment ago, without an answer.
      const isOwn = this.remembered.get(tokenHash)?.unanswered === askedAt?.getTime();
      if (isOwn || !needsAnswer) return undefined;
    }
    const question = this.ask(session)
      .catch((error: unknown) => {
        // The database is closed by then.
        if (this.isStopped) return;
        this.parts.logger.error(
          'The app could not ask the sign-in service again about somebody who is signed in',
          { problemCode: problemCodeOf(error), ...describeError(error) },
        );
      })
      .finally(() => {
        this.questions.delete(tokenHash);
      });
    this.questions.set(tokenHash, question);
    return question;
  }

  private isBeingAsked({ askedAt }: StoredSession): boolean {
    if (askedAt === undefined) return false;
    const age = this.parts.clock.now().getTime() - askedAt.getTime();
    return age > -CLOCKS_DIFFER_BY && age < LOST_AFTER_MS;
  }

  /** Asks, or waits for the answer of another process, and asks when that one does not get any. */
  private async ask(first: StoredSession): Promise<void> {
    const { repository, timers } = this.parts;
    const until = timers.now() + LOST_AFTER_MS + LOOK_EVERY_MS;
    let session = first;
    while (timers.now() < until && !this.isStopped) {
      if (!this.isBeingAsked(session)) {
        const opened = this.open(session);
        if (opened === undefined) {
          await repository.remove(session.tokenHash);
          return;
        }
        const question = await repository.beginQuestion(session);
        if (question !== undefined) {
          await this.askService(session, question, opened);
          return;
        }
      }
      await new Promise<void>((resolve) => {
        timers.after(LOOK_EVERY_MS, resolve);
      });
      const now = await repository.find(session.tokenHash);
      // It has ended, or is not to be asked about, or there is an answer.
      if (now?.refreshToken === undefined) return;
      if (now.answeredAt?.getTime() !== first.answeredAt?.getTime()) return;
      session = now;
    }
  }

  /** Undefined when nobody can ask with it any more. */
  private open(session: StoredSession): OpenedRefreshToken | undefined {
    const { refreshTokens } = this.parts;
    if (session.refreshToken === undefined) return undefined;
    try {
      return refreshTokens.open(session.refreshToken, session);
    } catch (error) {
      if (!(error instanceof SecretUnreadableError)) throw error;
      this.log(
        'KEY-01',
        'A session from the sign-in service was ended, because what it asks the service with does not ' +
          'open with this SECRET_KEY',
      );
      return undefined;
    }
  }

  private async askService(
    session: StoredSession,
    question: SessionQuestion,
    { token, subject }: OpenedRefreshToken,
  ): Promise<void> {
    const { refreshTokens, repository, accounts } = this.parts;
    const { tokenHash, accountId } = session;
    const known = this.remembered.get(tokenHash);
    if (known !== undefined) known.unanswered = question.askedAt.getTime();

    const { refreshToken: next, who } = await this.answerFor(token, subject);
    if (this.isStopped) return;
    const refreshToken = next && refreshTokens.seal({ token: next, subject }, session);
    if (!(who instanceof ServiceSignInError)) {
      const answer = { ...question, accountId, refreshToken };
      if (!(await accounts.follow(who, answer))) await repository.remove(tokenHash);
      return;
    }
    const { problem, code } = who;
    const more = { problem, ...(code === undefined ? {} : { code }) };
    if (!REFUSALS.has(problem)) {
      if (refreshToken !== undefined) await repository.keepRefreshToken(question, refreshToken);
      this.log(
        problemCodeOfService(problem),
        'The sign-in service could not be asked again about somebody who is signed in. They stay signed ' +
          'in for an hour at most after the last answer',
        more,
      );
      return;
    }
    // The answer before this one was lost, and a new token with it. So it says nothing about the person that
    // the service takes the old one no more.
    const isOwnFault = problem === 'refresh-refused' && session.askedAt !== undefined;
    if (isOwnFault) await repository.keepRefreshToken(question, undefined);
    else await repository.remove(tokenHash);
    this.log(
      'SIGNIN-15',
      'The sign-in service does not vouch for somebody any more who is signed in, so they have to sign in ' +
        'again',
      more,
    );
  }

  private async answerFor(token: Secret, subject: string): Promise<AskedAgain> {
    try {
      return await this.parts.provider.askAgain(token, subject);
    } catch (error) {
      if (!(error instanceof ServiceSignInError)) throw error;
      return { refreshToken: undefined, who: error };
    }
  }

  private async waitFor(work: Promise<unknown>, milliseconds: number): Promise<void> {
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<void>((resolve) => {
      cancel = this.parts.timers.after(milliseconds, resolve);
    });
    try {
      await Promise.race([work, timeUp]);
    } finally {
      cancel();
    }
  }

  private log(
    problemCode: ProblemCode,
    message: string,
    more: Readonly<Record<string, string>> = {},
  ): void {
    const key = `${problemCode} ${more['problem'] ?? ''}`;
    const once = this.told.get(key) ?? new OnceAnHour(this.parts.timers);
    this.told.set(key, once);
    once.run(() => {
      this.parts.logger.warn(`${message}. This is logged once an hour at most`, {
        problemCode,
        ...more,
      });
    });
  }
}

/** One that had a refresh token once goes on for as long as if the service did not answer. */
const longestWithoutToken = ({ answeredAt }: StoredSession): number =>
  answeredAt === undefined ? WITHOUT_REFRESH_TOKEN_MS : WITHOUT_ANSWER_MS;
