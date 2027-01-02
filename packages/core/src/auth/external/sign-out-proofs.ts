import type { Secret } from '../../credentials/secret.js';
import { describeError } from '../../errors/describe-error.js';
import type { AccountId } from '../../ids.js';
import type { Logger } from '../../ports/logger.js';
import { MOST_SESSIONS } from '../../ports/session-repository.js';
import type { Timers } from '../../ports/timers.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import { problemCodeOf } from '../../problems/problems.js';
import { OnceAnHour } from '../once-an-hour.js';
import type { Sessions } from '../sessions.js';

/** For all accounts together. They take 12 megabytes at most. */
export const MOST_PROOFS = 2_000;
/**
 * In characters. The proof goes into an address, and many servers refuse one of more than 8,000. A longer one
 * is as good as none.
 */
export const LONGEST_PROOF = 6_000;
/** So long at most does a proof stay after its session has ended. */
export const LOOK_EVERY_MS = 60_000;

export interface SignOutProofsParts {
  readonly sessions: Pick<Sessions, 'whichGoOn'>;
  readonly tokens: Pick<TokenGenerator, 'hashOf'>;
  readonly timers: Timers;
  readonly logger: Logger;
}

interface Kept {
  readonly accountId: AccountId;
  readonly proof: Secret;
}

/**
 * The ID tokens that the sign-in service gave for the sessions that are open, for when one of them signs out. Only
 * in memory, and only those that say nothing about a person (`FinishedLogin.proof`).
 *
 * Sessions end in many ways: somebody disables the account or changes the password, the service says no, a day
 * passes. None of them has to think of this. Once a minute it looks which sessions go on, and forgets the rest.
 */
export class SignOutProofs {
  /** By the hash of the session, the oldest first. Hidden from whatever prints an object. */
  readonly #kept = new Map<string, Kept>();
  private readonly failed: OnceAnHour;
  private cancel: (() => void) | undefined;
  private looking: Promise<void> = Promise.resolve();
  private isStopped = false;

  constructor(private readonly parts: SignOutProofsParts) {
    this.failed = new OnceAnHour(parts.timers);
  }

  get size(): number {
    return this.#kept.size;
  }

  /**
   * For when this session signs out. Call it when the session has begun. Nobody takes the place of somebody
   * else: with too many, one of the same account goes.
   */
  async keep(session: Secret, accountId: AccountId, proof: Secret | undefined): Promise<void> {
    if (this.isStopped || proof === undefined || proof.reveal().length > LONGEST_PROOF) return;
    this.#kept.set(this.parts.tokens.hashOf(session), { accountId, proof });
    this.lookLater();
    // An account has no more sessions than that, so some of these have ended.
    if (this.of(accountId).length > MOST_SESSIONS) await this.look();
    const own = this.of(accountId);
    const surplus = Math.max(own.length - MOST_SESSIONS, this.#kept.size - MOST_PROOFS, 0);
    for (const key of own.slice(0, surplus)) this.#kept.delete(key);
  }

  /** The one of this session, which nobody gets again. */
  take(session: Secret): Secret | undefined {
    const key = this.parts.tokens.hashOf(session);
    const kept = this.#kept.get(key);
    this.#kept.delete(key);
    return kept?.proof;
  }

  /** Forgets all. Afterwards nothing uses the database any more. */
  async stop(): Promise<void> {
    this.isStopped = true;
    this.cancel?.();
    this.#kept.clear();
    await this.looking;
  }

  private of(accountId: AccountId): readonly string[] {
    return [...this.#kept].filter(([, kept]) => kept.accountId === accountId).map(([key]) => key);
  }

  /** Once a minute, and only as long as there is something to forget. */
  private lookLater(): void {
    if (this.cancel !== undefined || this.isStopped || this.#kept.size === 0) return;
    this.cancel = this.parts.timers.after(LOOK_EVERY_MS, () => {
      this.looking = this.look().finally(() => {
        this.cancel = undefined;
        this.lookLater();
      });
    });
  }

  /** Never fails. */
  private async look(): Promise<void> {
    const { sessions, logger } = this.parts;
    // One that comes while this waits is not among them.
    const asked = [...this.#kept.keys()];
    try {
      const goOn = await sessions.whichGoOn(asked);
      for (const key of asked) if (!goOn.has(key)) this.#kept.delete(key);
    } catch (error) {
      if (this.isStopped) return;
      this.failed.run(() => {
        logger.error(
          'The app could not look which sessions from the sign-in service have ended, so it keeps what it ' +
            'needs to sign out there. It tries again in a minute. This is logged once an hour at most',
          { problemCode: problemCodeOf(error), ...describeError(error) },
        );
      });
    }
  }
}
