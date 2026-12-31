import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { AuditEntryError, checkAuditEntry, type AuditDetails } from './audit-entry.js';

const check = (action: string, details: AuditDetails = {}): void => {
  checkAuditEntry({ action, details });
};
const errorOf = (run: () => void): unknown => {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
};

describe('[audit-trail] what an entry may hold', () => {
  it.each([
    ['nothing more than what was done', 'login', {}],
    ['fixed words', 'login-refused', { reason: 'wrong_password' }],
    ['yes or no', 'profile-changed', { displayName: true, phone: false }],
    ['counts', 'reply-storing-changed', { deleted: 0, keptForDays: 36_500, companies: 100_000 }],
    [
      'ids of the app and of upstream',
      'sharing-granted',
      { account: '0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11', request: 'req-549c0580' },
    ],
  ])('is %s', (_what, action, details) => {
    expect(() => {
      check(action, details);
    }).not.toThrow();
  });

  it.each([
    ['a name', 'Synthetic Name'],
    ['a first name', 'Synthetic'],
    ['a mail address', 'someone@example.org'],
    ['the address of a computer', '192.0.2.1'],
    ['a newer address of a computer', '2001:db8::1'],
    ['a day', '1980-02-29'],
    ['a phone number', '+61 2 5550 1234'],
    ['only digits', '0491570156'],
    ['a street', '1 Example Street'],
    ['a password', 'correct horse'],
    ['a password with a digit', 'hunter2'],
    ['a website', 'https://example.org'],
    ['a sentence', 'Please delete my data.'],
    ['other letters', 'größe'],
    ['a line break after a word', 'login\n'],
    ['nothing', ''],
    ['very much', 'a'.repeat(65)],
    ['a number for a phone', 61_491_570_156],
    ['a number for a day', 19_800_229],
    ['the first number that is too large', 100_001],
    ['a part of a number', 0.5],
    ['less than nothing', -1],
    ['no number', Number.NaN],
    ['a number without an end', Infinity],
    ['a list', ['login']],
    ['more details', { reason: 'login' }],
    ['nothing at all', null],
    ['nothing given', undefined],
    ['a function', (): string => 'login'],
  ])('is not %s, and the error does not repeat it', (_what, value) => {
    const error = errorOf(() => {
      check('login', { reason: value } as AuditDetails);
    });
    expect(error).toBeInstanceOf(AuditEntryError);
    const shown = inspect(error, { depth: Infinity, showHidden: true });
    if (typeof value === 'string' && value !== '') expect(shown).not.toContain(value);
    if (typeof value === 'number' && value > 1) expect(shown).not.toContain(String(value));
  });

  it.each(['Synthetic Name', 'someone@example.org', '', 'login refused', '61491570156'])(
    'has no such text as the action or as the name of a detail: %j',
    (text) => {
      const errors = [
        errorOf(() => {
          check(text);
        }),
        errorOf(() => {
          check('login', { [text]: true });
        }),
      ];
      for (const error of errors) {
        expect(error).toBeInstanceOf(AuditEntryError);
        if (text !== '') expect(inspect(error, { showHidden: true })).not.toContain(text);
      }
    },
  );

  it.each([undefined, null, 'text', 7, ['login']])('is not %j in place of the details', (value) => {
    expect(() => {
      checkAuditEntry({ action: 'login', details: value as unknown as AuditDetails });
    }).toThrow(AuditEntryError);
  });
});
