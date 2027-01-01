import type { Secret } from '../../credentials/secret.js';
import { MOST_KEPT } from '../../limits/allowance.js';
import { SERVICE_LOGIN_MS } from '../../ports/auth-provider.js';
import type { Timers } from '../../ports/timers.js';

/**
 * What the app remembers about a browser while somebody signs in at the service and right after. It is only
 * in memory: after a restart, they press the button again. When the time is over, it is gone by itself, because
 * a refresh token can be in it. With too many, the oldest one goes.
 */
export class ForAWhile<Value> {
  /** In the order in which they came. Hidden from whatever prints an object. */
  readonly #kept = new Map<
    string,
    { readonly value: Value; readonly since: number; readonly cancel: () => void }
  >();

  constructor(private readonly timers: Pick<Timers, 'now' | 'after'>) {}

  get size(): number {
    return this.#kept.size;
  }

  /** `key` is random, and only this browser has it. */
  keep(key: Secret, value: Value): void {
    const text = key.reveal();
    this.drop(text);
    const [oldest] = this.#kept.keys();
    if (this.#kept.size >= MOST_KEPT && oldest !== undefined) this.drop(oldest);
    const cancel = this.timers.after(SERVICE_LOGIN_MS, () => {
      this.#kept.delete(text);
    });
    this.#kept.set(text, { value, since: this.timers.now(), cancel });
  }

  find(key: Secret | undefined): Value | undefined {
    const found = key && this.#kept.get(key.reveal());
    // The timer can come late.
    const isOver = found && this.timers.now() - found.since >= SERVICE_LOGIN_MS;
    return isOver === true ? undefined : found?.value;
  }

  forget(key: Secret): void {
    this.drop(key.reveal());
  }

  private drop(text: string): void {
    this.#kept.get(text)?.cancel();
    this.#kept.delete(text);
  }
}
