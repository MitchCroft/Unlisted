import { Allowance } from '../../limits/allowance.js';
import { AtMost } from '../../limits/at-most.js';
import type { Timers } from '../../ports/timers.js';
import { loginNameOf } from '../login-name.js';
import { visitorOf } from '../visitor.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The numbers of docs/architecture/decisions/0037-links-that-work-once.md. */
export const LINK_LIMITS = {
  /** Tokens that do not work, by one visitor at once. Then one more a minute. */
  wrongTokens: 10,
  /** Links that are asked for with an address: for one address in any hour. */
  perAddress: 3,
  /** By one visitor at once. Then one more every 3 minutes. */
  perVisitor: 5,
  /** All together in any hour, so that nobody uses up the mail account of whoever runs the app. */
  together: 60,
} as const;

interface Wait {
  readonly ok: false;
  readonly reason: 'wait';
  readonly seconds: number;
}

export type TokenTry =
  | {
      readonly ok: true;
      /** The token was right, or nothing was looked up, so the try does not count. */
      readonly giveBack: () => void;
    }
  | Wait;

export type MayAsk =
  | {
      readonly ok: true;
      /** False when nothing is to be sent. Whoever asked gets the same answer all the same. */
      readonly sends: boolean;
    }
  | Wait;

const ALL = 'all';
const wait = (waitMs: number): Wait => ({
  ok: false,
  reason: 'wait',
  seconds: Math.ceil(waitMs / 1000),
});

/**
 * How often strangers can try a link or ask for one. It is in the memory of this process, as `SignInLimits`
 * is: a restart clears it, and two processes count by themselves. What admins do counts nowhere, so nobody can
 * keep an admin from helping.
 */
export class LinkLimits {
  private readonly tokens = new Allowance(
    LINK_LIMITS.wrongTokens,
    LINK_LIMITS.wrongTokens * MINUTE_MS,
  );
  private readonly visitors = new Allowance(
    LINK_LIMITS.perVisitor,
    LINK_LIMITS.perVisitor * 3 * MINUTE_MS,
  );
  private readonly addresses = new AtMost(LINK_LIMITS.perAddress, HOUR_MS);
  private readonly together = new AtMost(LINK_LIMITS.together, HOUR_MS);

  constructor(private readonly timers: Pick<Timers, 'now'>) {}

  /** Counts a token before it is looked up, so that many at the same moment do not get through. */
  tryToken(from: string | undefined): TokenTry {
    const [now, visitor] = [this.timers.now(), visitorOf(from) ?? 'unknown'];
    const waitMs = this.tokens.waitFor(visitor, now);
    if (waitMs > 0) return wait(waitMs);
    this.tokens.take(visitor, now);
    return {
      ok: true,
      giveBack: () => {
        this.tokens.giveBack(visitor);
      },
    };
  }

  /**
   * Counts what was typed, whether or not somebody has the address. It never says that there were too many for
   * this address, because whoever asks for somebody else has no business to know.
   */
  mayAsk(typed: string, from: string | undefined): MayAsk {
    const [now, visitor] = [this.timers.now(), visitorOf(from) ?? 'unknown'];
    const waitMs = Math.max(this.visitors.waitFor(visitor, now), this.together.waitFor(ALL, now));
    if (waitMs > 0) return wait(waitMs);
    this.visitors.take(visitor, now);
    const address = loginNameOf(typed);
    // Nothing goes out for these, so they use up nothing that others need.
    if (address === undefined || !this.addresses.has(address, now)) {
      return { ok: true, sends: false };
    }
    this.addresses.take(address, now);
    this.together.take(ALL, now);
    return { ok: true, sends: true };
  }
}
