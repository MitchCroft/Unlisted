import { inspect } from 'node:util';
import { Secret, TooManyPasswordsError, UnreadableHashError } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { Argon2PasswordHasher, HASH_OF_NOBODY } from './argon2-password-hasher.js';

const PASSWORD = new Secret('marker horse battery staple');
const WRONG = new Secret('marker horse battery stapl');

/** `$argon2id$v=19$m=..,t=..,p=..$salt$hash`, without what is random. */
const formOf = (hash: string): readonly string[] =>
  hash.split('$').map((part, index) => (index < 4 ? part : String(part.length)));

const failureOf = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('It did not fail');
};

// Each hash takes a fifth of a second alone, and longer on a busy machine.
describe('[local-accounts] a password as argon2id', { timeout: 30_000 }, () => {
  const hasher = new Argon2PasswordHasher();

  it('is stored with 64 MiB, 3 passes and a salt of its own, and never as it was typed', async () => {
    const [one, two] = await Promise.all([hasher.hash(PASSWORD), hasher.hash(PASSWORD)]);
    // 16 random bytes and 32 of the hash.
    expect(formOf(one)).toEqual(['', 'argon2id', 'v=19', 'm=65536,t=3,p=1', '22', '43']);
    expect(one.split('$')[4]).not.toBe(two.split('$')[4]);
    expect(one.split('$')[5]).not.toBe(two.split('$')[5]);
    expect(one).not.toContain('marker');
    expect(await hasher.verify(PASSWORD, one)).toBe(true);
    expect(await hasher.verify(WRONG, one)).toBe(false);
  });

  it('takes the same work for an address that nobody has, and is never right', async () => {
    // The settings and the lengths are all that the work depends on.
    expect(formOf(HASH_OF_NOBODY)).toEqual(formOf(await hasher.hash(PASSWORD)));
    expect(await hasher.verify(PASSWORD, undefined)).toBe(false);
  });

  it('is the same however a system writes its letters', async () => {
    const stored = await hasher.hash(new Secret('ren\u00E9e has 12 more'));
    expect(await hasher.verify(new Secret('rene\u0301e has 12 more'), stored)).toBe(true);
  });

  it('still works after the settings were changed', async () => {
    // `marker horse battery staple`, with 19 MiB and 2 passes.
    const { hash } = await import('@node-rs/argon2');
    const older = await hash(PASSWORD.reveal(), { memoryCost: 19_456, timeCost: 2 });
    expect(await hasher.verify(PASSWORD, older)).toBe(true);
    expect(await hasher.verify(WRONG, older)).toBe(false);
  });

  it.each([
    ['nothing', ''],
    ['the password itself', PASSWORD.reveal()],
    ['a cut hash', HASH_OF_NOBODY.slice(0, -1)],
    ['a longer hash', `${HASH_OF_NOBODY}A`],
    ['another kind', HASH_OF_NOBODY.replace('argon2id', 'argon2i')],
    ['a hash of another program', '$2b$12$markermarkermarkermarker'],
    ['a line more', `${HASH_OF_NOBODY}\n`],
    // Bits that no hash has. The package itself refuses both, with an error of its own.
    ['a salt that is no salt', HASH_OF_NOBODY.replace(/A(?=\$)/, 'B')],
    ['a hash with an end that none has', HASH_OF_NOBODY.replace(/A$/, 'B')],
    ['settings that are none', HASH_OF_NOBODY.replace('t=3', 't=0')],
    ['too little memory', HASH_OF_NOBODY.replace('65536', '7')],
    // It would take a gigabyte.
    ['a hash that asks for too much', HASH_OF_NOBODY.replace('65536', '1000000')],
  ])('cannot be checked against %s, and the error repeats nothing', async (_, stored) => {
    const error = await failureOf(hasher.verify(PASSWORD, stored));
    expect(error).toBeInstanceOf(UnreadableHashError);
    const all = inspect(error, { depth: Infinity, showHidden: true });
    expect(all.replaceAll(/^ +at .*$/gm, '')).not.toMatch(/marker|AAAA/);
  });

  it('waits for its turn, and too many others are turned away', async () => {
    const own = new Argon2PasswordHasher();
    const stored = await own.hash(PASSWORD);
    const answers = await Promise.allSettled(
      Array.from({ length: 60 }, (_, index) => own.verify(index % 2 ? WRONG : PASSWORD, stored)),
    );
    // Two at once, and 50 who wait.
    const [taken, away] = [answers.slice(0, 52), answers.slice(52)];
    expect(taken.map((answer) => answer.status === 'fulfilled' && answer.value)).toEqual(
      taken.map((_, index) => index % 2 === 0),
    );
    for (const answer of away) {
      expect(answer.status === 'rejected' && (answer.reason as unknown)).toBeInstanceOf(
        TooManyPasswordsError,
      );
    }
    expect(await own.verify(PASSWORD, stored)).toBe(true);
  });
});
