import {
  TooManyPasswordsError,
  UnreadableHashError,
  type PasswordHasher,
  type Secret,
} from '@unlisted/core';
import { hash, verify } from '@node-rs/argon2';

/**
 * The second choice that RFC 9106 recommends, for when 2 GiB are too much, but with one thread. 64 MiB of
 * memory for each guess is what makes it dear to try many at once on graphics cards. A sign-in takes about
 * a fifth of a second on a server, and up to a second on a small computer at home. That is fine for
 * something people do once in a few weeks. OWASP asks for 19 MiB and 2 passes at least.
 *
 * One thread, because four would take four processors from everything else for one sign-in.
 *
 * What is stored names its settings, so passwords from before a change still work. If they are ever
 * raised, a sign-in with an older hash takes less time than one with an unknown address, until that hash
 * is made anew. See docs/architecture/decisions, 0017.
 */
const SETTINGS = {
  /** `Algorithm.Argon2id`. The package has it only as a `const enum`, which this build cannot read. */
  algorithm: 2,
  memoryCost: 64 * 1024,
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;

/** Each needs 64 MiB, and a thread of the four that Node also reads files with. */
const AT_ONCE = 2;
/** So that many tries at the same moment cannot fill the memory. The last one waits a few seconds. */
const MOST_WAITING = 50;

/**
 * The only form that `hash` makes, with these settings or others. The last letters of the salt and of the
 * hash have a few bits too many, which are always 0. What does not fit here is damaged.
 */
const STORED = new RegExp(
  [
    '^',
    'argon2id',
    'v=19',
    'm=[1-9]\\d{3,5},t=[1-9]\\d?,p=[1-9]\\d?',
    '[A-Za-z0-9+/]{21}[AQgw]',
    '[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$',
  ].join('\\$'),
);

const COSTS = [
  `m=${String(SETTINGS.memoryCost)}`,
  `t=${String(SETTINGS.timeCost)}`,
  `p=${String(SETTINGS.parallelism)}`,
].join(',');
/** For an address that nobody has. No password has a hash of zeros, and finding that out takes as long. */
export const HASH_OF_NOBODY = ['', 'argon2id', 'v=19', COSTS, 'A'.repeat(22), 'A'.repeat(43)].join(
  '$',
);

/** Passwords as argon2id, each with 16 random bytes of salt that the package adds. */
export class Argon2PasswordHasher implements PasswordHasher {
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  hash(password: Secret): Promise<string> {
    return this.inTurn(() => hash(normalised(password), SETTINGS));
  }

  async verify(password: Secret, stored: string | undefined): Promise<boolean> {
    if (stored !== undefined && !STORED.test(stored)) throw new UnreadableHashError();
    const isRight = await this.inTurn(() => verify(stored ?? HASH_OF_NOBODY, normalised(password)));
    return isRight && stored !== undefined;
  }

  private async inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
    if (this.busy < AT_ONCE) this.busy += 1;
    else {
      if (this.waiting.length >= MOST_WAITING) throw new TooManyPasswordsError();
      // Whoever is done passes its place on, so `busy` stays as it is.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next === undefined) this.busy -= 1;
      else next();
    }
  }
}

/** The same bytes, whether a system writes an accent as a part of its letter or behind it. */
const normalised = (password: Secret): string => password.reveal().normalize('NFKC');
