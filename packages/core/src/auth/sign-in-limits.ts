import { Allowance, MOST_KEPT } from '../limits/allowance.js';
import type { Timers } from '../ports/timers.js';

/** So many failed tries at once, and then one more each time a part of the 15 minutes has passed. */
export const TRIES = {
  /** With one address, by one visitor. */
  perLogin: 5,
  /** With any addresses, by one visitor. */
  perVisitor: 20,
  /** With one address, by all visitors together who have not signed in with it from where they are. */
  perAddress: 50,
  /** In one browser in which somebody has signed in with this address, wherever it is. */
  perBrowser: 5,
} as const;
const IN_MS = 15 * 60_000;
/** For so long, a visitor who has signed in counts as known. As long as a session can last. */
const KNOWN_FOR_MS = 30 * 24 * 60 * 60_000;

export type Try =
  | {
      readonly ok: true;
      /** The password was right. The try does not count, and the visitor is known from now on. */
      succeeded(): void;
      /** Nothing was checked, so the try does not count. */
      notChecked(): void;
    }
  | { readonly ok: false; readonly seconds: number };

/**
 * Limits how often passwords can be guessed. Nobody is ever locked out for good, because that is what a
 * stranger could do to somebody else:
 *
 * - Each limit gives one try back after a while, so a wait is over minutes after the guessing at most.
 * - What one stranger does counts for that stranger. It keeps nobody else waiting, unless they count as
 *   the same visitor.
 * - Strangers at about a dozen places can use up the tries for one email address, for as long as they go
 *   on. One connection with very many IPv6 addresses can be that many. Then its owner has to wait too,
 *   unless they have signed in from where they are now, or in the browser that they use. Open sessions go on.
 *
 * It counts what was typed, whether or not somebody has that address, so a wait says nothing about it. All
 * of it is in the memory of this process: a restart clears it, also who has signed in from where, and two
 * processes count by themselves. Only a known browser stays known (`KnownBrowsers`).
 */
export class SignInLimits {
  private readonly perLogin: Allowance;
  private readonly perVisitor: Allowance;
  private readonly perAddress: Allowance;
  private readonly perBrowser: Allowance;
  /** When each known visitor last signed in. The oldest first. */
  private readonly known = new Map<string, number>();

  constructor(private readonly timers: Timers) {
    this.perLogin = new Allowance(TRIES.perLogin, IN_MS);
    this.perVisitor = new Allowance(TRIES.perVisitor, IN_MS);
    this.perAddress = new Allowance(TRIES.perAddress, IN_MS);
    this.perBrowser = new Allowance(TRIES.perBrowser, IN_MS);
  }

  /**
   * Counts a try before the password is checked, so that many at the same moment do not get through.
   *
   * `browser` is the number of a browser that is known for this address. It has tries of its own, so that
   * strangers do not keep it waiting, also not one in the same network. Only the limit for all tries of a
   * visitor counts for it as well. So whoever has copied its mark can try 5 times, and then once every 3
   * minutes.
   */
  take(loginName: string, from: string | undefined, browser?: string): Try {
    const now = this.timers.now();
    const visitor = from ?? 'unknown';
    const login = JSON.stringify([visitor, loginName]);
    const limits: (readonly [Allowance, string])[] = [[this.perVisitor, visitor]];
    if (browser === undefined) {
      limits.push([this.perLogin, login]);
      if (!this.isKnown(login, now)) limits.push([this.perAddress, loginName]);
    } else {
      limits.push([this.perBrowser, browser]);
    }
    const waitMs = Math.max(...limits.map(([allowance, key]) => allowance.waitFor(key, now)));
    // A refused try counts nowhere, so trying on does not make anybody wait longer.
    if (waitMs > 0) return { ok: false, seconds: Math.ceil(waitMs / 1000) };
    for (const [allowance, key] of limits) allowance.take(key, now);
    const giveBack = (): void => {
      for (const [allowance, key] of limits) allowance.giveBack(key);
    };
    return {
      ok: true,
      succeeded: () => {
        giveBack();
        this.known.delete(login);
        this.known.set(login, this.timers.now());
        const [oldest] = this.known.keys();
        if (this.known.size > MOST_KEPT && oldest !== undefined) this.known.delete(oldest);
      },
      notChecked: giveBack,
    };
  }

  private isKnown(login: string, now: number): boolean {
    const signedInAt = this.known.get(login);
    return signedInAt !== undefined && now - signedInAt < KNOWN_FOR_MS;
  }
}
