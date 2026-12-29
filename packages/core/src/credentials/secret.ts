/**
 * A password or token in plaintext, on its way in or out of storage. Logging it, putting it in an
 * error or in JSON, or taking a test snapshot of it shows `[secret]`; only `reveal` gives the value.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    if (value === '') throw new Error('A secret cannot be empty');
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return '[secret]';
  }

  toJSON(): string {
    return '[secret]';
  }
}

/**
 * A stored secret that cannot be opened: the key is another one, the value was changed, or it was
 * sealed for something else. It has no `cause` and never repeats the value.
 */
export class SecretUnreadableError extends Error {
  override readonly name = 'SecretUnreadableError';
}
