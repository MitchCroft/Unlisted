/**
 * A password or token in plaintext, on its way in or out of storage. Logging it, putting it in an
 * error or in JSON, or taking a test snapshot of it shows `[secret]`; only `reveal` gives the value.
 * Test matchers see no difference between two of them either, so compare what `reveal` returns.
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

/** An existing mailbox was saved without a password, which would have lost the stored one. */
export class SecretRequiredError extends Error {
  override readonly name = 'SecretRequiredError';

  constructor() {
    super(
      'Changing a mailbox needs its password. To take the password away, remove it explicitly.',
    );
  }
}

/** The person has no such mailbox, or no longer: it may have been removed during an edit. */
export class MailConnectionNotFoundError extends Error {
  override readonly name = 'MailConnectionNotFoundError';

  constructor() {
    super('This person has no such mail connection');
  }
}
