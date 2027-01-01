import type { Secret, Timers, TokenGenerator } from '@unlisted/core';

/** How long somebody has to sign in at the service. */
export const LOGIN_LIMIT_MS = 15 * 60_000;
/** With one more, the oldest one goes. They take a few megabytes. */
export const MOST_OPEN_LOGINS = 10_000;

interface OpenLogin<Login> {
  readonly login: Login;
  readonly began: number;
}

/**
 * The logins that have begun and not ended. They are only in memory: after a restart, whoever was at the
 * service at that moment presses the button again.
 */
export class OpenLogins<Login> {
  /** In the order in which they began. Hidden from whatever prints an object. */
  readonly #open = new Map<string, OpenLogin<Login>>();

  constructor(
    private readonly tokens: Pick<TokenGenerator, 'newToken'>,
    private readonly timers: Pick<Timers, 'now'>,
  ) {}

  /** What it returns is the only way to get the login back. */
  add(login: Login): Secret {
    const now = this.timers.now();
    for (const [key, { began }] of this.#open) {
      if (this.#open.size < MOST_OPEN_LOGINS && !isOver(began, now)) break;
      this.#open.delete(key);
    }
    const token = this.tokens.newToken();
    this.#open.set(token.reveal(), { login, began: now });
    return token;
  }

  /** Each one can be taken once. */
  take(token: Secret): Login | undefined {
    const key = token.reveal();
    const found = this.#open.get(key);
    this.#open.delete(key);
    return found === undefined || isOver(found.began, this.timers.now()) ? undefined : found.login;
  }
}

const isOver = (began: number, now: number): boolean => now - began >= LOGIN_LIMIT_MS;
