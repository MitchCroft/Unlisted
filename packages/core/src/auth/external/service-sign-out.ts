import type { Secret } from '../../credentials/secret.js';
import { describeError } from '../../errors/describe-error.js';
import {
  ServiceSignInError,
  type ServiceAuthProvider,
  type ServiceSignOutAddress,
} from '../../ports/auth-provider.js';
import type { Logger } from '../../ports/logger.js';
import type { Timers } from '../../ports/timers.js';
import { problemCodeOf } from '../../problems/problems.js';
import { OnceAnHour } from '../once-an-hour.js';
import { problemCodeOfService } from './service-sign-in.js';
import type { SignOutProofs } from './sign-out-proofs.js';

/** Whoever signs out waits no longer for the service. */
export const SIGN_OUT_WAIT_MS = 3_000;

const LOGGED_OUT_HERE = 'The session in Unlisted is over, and the one at the service may go on';

export interface ServiceSignOutParts {
  readonly provider: Pick<ServiceAuthProvider, 'signOutAddress'>;
  readonly proofs: Pick<SignOutProofs, 'take'>;
  readonly timers: Timers;
  readonly logger: Logger;
}

/**
 * Signing out at the sign-in service too, after the session here has ended.
 *
 * Some services send the browser back only if the app shows the proof from the login again. Without one that may be
 * in an address, and after a restart, the browser signs out at the service all the same, and stays there.
 */
export class ServiceSignOut {
  private readonly told = new Map<string, OnceAnHour>();

  constructor(private readonly parts: ServiceSignOutParts) {}

  /**
   * Where the browser of this session signs out at the service. Ask only when the session here is over.
   * Undefined when the service names no address, or does not answer soon enough. Never fails, because there is
   * nothing left that whoever signs out could do about it.
   */
  async addressFor(session: Secret): Promise<ServiceSignOutAddress | undefined> {
    const { provider, proofs } = this.parts;
    const proof = proofs.take(session);
    try {
      const address = await this.soonEnough(provider.signOutAddress(proof));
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
