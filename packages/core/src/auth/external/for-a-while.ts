import type { Secret } from '../../credentials/secret.js';
import { MOST_KEPT } from '../../limits/allowance.js';
import { SERVICE_LOGIN_MS } from '../../ports/auth-provider.js';
import type { Timers } from '../../ports/timers.js';

/**
 * What the app remembers about a browser while somebody signs in at the service and right after. It is only
 * in memory: after a restart, they press the button again. With too many, the oldest one goes.
 */
export class ForAWhile<Value> {
  /** In the order in which they came. Hidden from whatever prints an object. */
  readonly #kept = new Map<string, { readonly value: Value; readonly since: number }>();

  constructor(private readonly timers: Pick<Timers, 'now'>) {}

  /** `key` is random, and only this browser has it. */
  keep(key: Secret, value: Value): void {
    const now = this.timers.now();
    for (const [each, { since }] of this.#kept) {
      if (this.#kept.size < MOST_KEPT && !isOver(since, now)) break;
      this.#kept.delete(each);
    }
    this.#kept.set(key.reveal(), { value, since: now });
  }

  find(key: Secret | undefined): Value | undefined {
    const found = key && this.#kept.get(key.reveal());
    return found === undefined || isOver(found.since, this.timers.now()) ? undefined : found.value;
  }

  forget(key: Secret): void {
    this.#kept.delete(key.reveal());
  }
}

const isOver = (since: number, now: number): boolean => now - since >= SERVICE_LOGIN_MS;
