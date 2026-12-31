import { describe, expect, it } from 'vitest';
import { checkMailPassword, MOST_PASSWORD_CHARACTERS } from './mail-password.js';

/** What a person reads, or nothing when the password is accepted. */
const message = (password: unknown): string => {
  const check = checkMailPassword(password);
  return check.ok ? '' : check.problems.map((problem) => problem.message).join('\n');
};

/** Every character from the space to `~`: the ones that a login can carry. */
const PLAIN = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));

const UNUSABLE = {
  'a letter with an accent': '\u00e4',
  'a letter with its accent apart': 'a\u0308',
  'a letter of another alphabet': '\u0436',
  'a wide letter': '\uff41',
  'a curly quotation mark': '\u201c',
  'a long dash': '\u2013',
  'a pound sign': '\u00a3',
  'an emoji': '\u{1f511}',
  'half of an emoji': '\ud83d',
  'a space that does not break': '\u00a0',
  'an invisible character': '\u200b',
  'a byte order mark': '\ufeff',
  'a tab': '\t',
  'a line feed': '\n',
  'a Windows line break': '\r\n',
  'a null byte': '\0',
  'an escape': '\x1b',
  'a delete character': '\x7f',
  'a control character above ASCII': '\x85',
  'a line separator': '\u2028',
} as const;

describe('[mail-password] a password that can log in is accepted', () => {
  it.each(PLAIN)('accepts %j, alone and in the middle', (character) => {
    expect(checkMailPassword(character)).toEqual({ ok: true });
    expect(checkMailPassword(`synthetic${character}password`)).toEqual({ ok: true });
  });

  it.each([
    PLAIN.join(''),
    'abcd efgh ijkl mnop',
    ' synthetic password ',
    '   ',
    `p"w$rd'\\ %s {} ,=`,
    'x'.repeat(1_000),
  ])('accepts %j', (password) => {
    expect(checkMailPassword(password)).toEqual({ ok: true });
  });
});

describe('[mail-password] a password that cannot log in is refused', () => {
  it.each(Object.entries(UNUSABLE))('refuses %s, wherever it is', (_, character) => {
    for (const password of [
      character,
      `${character}synthetic`,
      `synthetic${character}password`,
      `synthetic${character}`,
    ]) {
      expect(message(password)).toMatch(/^Password: .*cannot log in/);
    }
  });

  it('refuses one that is far longer than any password, with the limit', () => {
    expect(message('x'.repeat(MOST_PASSWORD_CHARACTERS + 1))).toMatch(/^Password: .*1000/);
    expect(message('x'.repeat(200_000))).toMatch(/^Password: .*1000/);
  });

  it('says what works, and what to do', () => {
    expect(message('p\u00e4ss')).toMatch(/a to z.*digits, spaces.*signs.*type it.*app password/);
  });

  it.each(['', null, undefined, 7, ['synthetic'], {}])('asks for a password for %j', (password) => {
    expect(message(password)).toMatch(/^Password: Enter /);
  });
});

describe('[mail-password] the answer tells nothing about the password', () => {
  it('is the same for every password that cannot log in', () => {
    const answers = Object.values(UNUSABLE).flatMap((character) =>
      ['', 'Synthetic-7', 'synthetic '.repeat(50)].flatMap((text) => [
        JSON.stringify(checkMailPassword(`${character}${text}`)),
        JSON.stringify(checkMailPassword(`${text}${character}`)),
      ]),
    );
    expect(new Set(answers).size).toBe(1);
  });

  it('has only the field and the message', () => {
    for (const password of ['', 'p\u00e4ss']) {
      expect(checkMailPassword(password)).toStrictEqual({
        ok: false,
        problems: [{ field: 'password', message: expect.any(String) as string }],
      });
    }
  });
});
