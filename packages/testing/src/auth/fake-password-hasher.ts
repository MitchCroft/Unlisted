import {
  TooManyPasswordsError,
  UnreadableHashError,
  type PasswordHasher,
  type Secret,
} from '@unlisted/core';

/** Answers like the real one and takes no time. It keeps the passwords, so it is for tests only. */
export class FakePasswordHasher implements PasswordHasher {
  private readonly passwords = new Map<string, string>();
  /** How often it did the work of one hash. The real one takes time for each. */
  work = 0;
  /** While this is true, too many others wait. */
  isBusy = false;

  async hash(password: Secret): Promise<string> {
    await this.doWork();
    const hash = `fake-hash-${String(this.passwords.size + 1)}`;
    this.passwords.set(hash, password.reveal().normalize('NFKC'));
    return hash;
  }

  async verify(password: Secret, hash: string | undefined): Promise<boolean> {
    const known = hash === undefined ? undefined : this.passwords.get(hash);
    if (hash !== undefined && known === undefined) throw new UnreadableHashError();
    await this.doWork();
    return known !== undefined && known === password.reveal().normalize('NFKC');
  }

  private async doWork(): Promise<void> {
    await Promise.resolve();
    if (this.isBusy) throw new TooManyPasswordsError();
    this.work += 1;
  }
}
