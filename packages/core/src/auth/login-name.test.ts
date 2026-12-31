import { describe, expect, it } from 'vitest';
import { loginNameOf } from './login-name.js';

describe('[local-accounts] the address that somebody signs in with', () => {
  it.each([
    ['ann@example.org', 'ann@example.org'],
    [' Ann@Example.ORG\n', 'ann@example.org'],
    ['ann+two@mail.example.org', 'ann+two@mail.example.org'],
    // The same letter, as one sign and as two.
    ['ren\u00E9e@example.org', 'ren\u00E9e@example.org'],
    ['rene\u0301e@example.org', 'ren\u00E9e@example.org'],
  ])('%j is %j', (typed, name) => {
    expect(loginNameOf(typed)).toBe(name);
  });

  it.each([
    '',
    'ann',
    'ann@example',
    '@example.org',
    'ann@',
    'ann@example..org',
    'ann@.example.org',
    'a@b@example.org',
    'ann example@example.org',
    'ann@example.org, ben@example.org',
    'Ann <ann@example.org>',
    // One that looks the same as another one, but is not.
    'ann\u200B@example.org',
    'ann\u0000@example.org',
    `${'a'.repeat(250)}@example.org`,
  ])('%j is none', (typed) => {
    expect(loginNameOf(typed)).toBeUndefined();
  });

  it('takes no time for a very long text', () => {
    expect(loginNameOf(`${'a.'.repeat(5_000_000)}@`)).toBeUndefined();
  });
});
