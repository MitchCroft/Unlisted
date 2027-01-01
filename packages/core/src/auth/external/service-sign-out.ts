import type { Secret } from '../../credentials/secret.js';
import { describeError } from '../../errors/describe-error.js';
import {
  ServiceSignInError,
  type ServiceAuthProvider,
  type ServiceSignOutAddress,
} from '../../ports/auth-provider.js';
import type { Logger } from '../../ports/logger.js';
import type { Timers } from '../../ports/timers.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import { problemCodeOf } from '../../problems/problems.js';
import { OnceAnHour } from '../once-an-hour.js';
import type { SessionLimits } from '../sessions.js';
import { problemCodeOfService } from './service-sign-in.js';

/** With one more, the oldest one goes. They take 12 megabytes at most. */
export const MOST_PROOFS = 2_000;
/**
 * In characters. The proof goes into an address, and many servers refuse one of more than 8,000. A longer one
 * is as good as none.
 */
export const LONGEST_PROOF = 6_000;
/** Whoever signs out waits no longer for the service. */
export const SIGN_OUT_WAIT_MS = 3_000;

const LOGGED_OUT_HERE = 'The session in Unlisted is over, and the one at the service may go on';

export interface ServiceSignOutParts {
  readonly provider: Pick<ServiceAuthProvider, 'signOutAddress'>;
  readonly tokens: Pick<TokenGenerator, 'hashOf'>;
  readonly timers: Timers;
  readonly logger: Logger;
  /** How long a session lasts. Nobody needs its proof for longer. */
  readonly limits: Pick<SessionLimits, 'absoluteMs'>;
}

/**
 * Signing out at the sign-in service too, after the session here has ended.
 *
 * Some services send the browser back only if the app shows the proof from the login again. It is kept only in
 * memory, because it has the name, the address and the groups of somebody. After a restart it is gone: then
 * the browser signs out at the service all the same, and stays there.
 */
export class ServiceSignOut {
  /** By the hash of the session, the oldest first. Hidden from whatever prints an object. */
  readonly #proofs = new Map<string, { readonly proof: Secret; readonly since: number }>();
  private readonly told = new Map<string, OnceAnHour>();

  constructor(private readonly parts: ServiceSignOutParts) {}

  /** For when this session signs out. */
  keep(session: Secret, proof: Secret): void {
    const { tokens, timers, limits } = this.parts;
    const now = timers.now();
    for (const [key, { since }] of this.#proofs) {
      if (this.#proofs.size < MOST_PROOFS && now - since < limits.absoluteMs) break;
      this.#proofs.delete(key);
    }
    if (proof.reveal().length > LONGEST_PROOF) return;
    this.#proofs.set(tokens.hashOf(session), { proof, since: now });
  }

  /** The session has ended in another way. */
  forget(session: Secret): void {
    this.#proofs.delete(this.parts.tokens.hashOf(session));
  }

  /**
   * Where the browser of this session signs out at the service. Ask only when the session here is over.
   * Undefined when the service names no address, or does not answer soon enough. Never fails, because there is
   * nothing left that whoever signs out could do about it.
   */
  async addressFor(session: Secret): Promise<ServiceSignOutAddress | undefined> {
    const key = this.parts.tokens.hashOf(session);
    const kept = this.#proofs.get(key);
    this.#proofs.delete(key);
    try {
      const address = await this.soonEnough(this.parts.provider.signOutAddress(kept?.proof));
      if (address === undefined) {
        this.once('no address', () => {
          this.parts.logger.info(
            `The sign-in service names no address for signing out. ${LOGGED_OUT_HERE}`,
          );
        });
      }
      return address;
    } catch (error) {
      this.log(error);
      return undefined;
    }
  }

  private async soonEnough<Result>(work: Promise<Result>): Promise<Result> {
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<never>((_resolve, reject) => {
      cancel = this.parts.timers.after(SIGN_OUT_WAIT_MS, () => {
        reject(new ServiceSignInError('no-answer'));
      });
    });
    try {
      return await Promise.race([work, timeUp]);
    } finally {
      cancel();
    }
  }

  private log(error: unknown): void {
    const message = `Somebody could not be sent to the sign-in service to sign out. ${LOGGED_OUT_HERE}`;
    if (!(error instanceof ServiceSignInError)) {
      const fields = { problemCode: problemCodeOf(error), ...describeError(error) };
      this.parts.logger.error(message, fields);
      return;
    }
    const { problem, code } = error;
    this.once(problem, () => {
      this.parts.logger.warn(`${message}. This is logged once an hour at most`, {
        problemCode: problemCodeOfService(problem),
        problem,
        ...(code === undefined ? {} : { code }),
      });
    });
  }

  private once(what: string, work: () => void): void {
    const once = this.told.get(what) ?? new OnceAnHour(this.parts.timers);
    this.told.set(what, once);
    once.run(work);
  }
}
