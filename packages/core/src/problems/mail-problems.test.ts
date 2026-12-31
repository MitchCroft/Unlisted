import { describe, expect, it } from 'vitest';
import { mailProblemCode } from './mail-problems.js';

describe('[error-codes] why sending or reading mail stopped', () => {
  it('has the same code for two reasons only when they are put right in the same way', () => {
    // A provider that names its limit, and one that does not.
    expect(mailProblemCode('sending-limit')).toBe(mailProblemCode('refused-for-now'));
    const others = [
      'wrong-password',
      'server-unreachable',
      'bad-certificate',
      'sending-limit',
      'sender-refused',
      'addresses-refused',
      'address-not-supported',
      'sender-not-checked',
      'server-not-usable',
      'disk-full',
    ] as const;
    expect(new Set(others.map(mailProblemCode)).size).toBe(others.length);
  });

  it('has none of its own when the person only has to try, look or agree again', () => {
    const problems = [
      'busy',
      'letters-changed',
      'no-consent',
      'not-chosen',
      'interrupted',
    ] as const;
    for (const problem of problems) {
      expect(mailProblemCode(problem)).toBe('APP-01');
    }
  });
});
