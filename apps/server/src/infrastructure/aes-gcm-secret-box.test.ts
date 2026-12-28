import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AesGcmSecretBox } from './aes-gcm-secret-box.js';

describe('[encryption-at-rest] AesGcmSecretBox', () => {
  const box = new AesGcmSecretBox(randomBytes(32));

  it('round-trips a secret', () => {
    expect(box.open(box.seal('app-password-123'))).toBe('app-password-123');
  });

  it('does not put the plaintext in the stored value', () => {
    expect(box.seal('app-password-123')).not.toContain('app-password-123');
  });

  it('uses a fresh IV, so the same secret seals differently each time', () => {
    expect(box.seal('same')).not.toBe(box.seal('same'));
  });

  it('refuses a value that was changed', () => {
    const sealed = box.seal('app-password-123');
    const changed = `${sealed.slice(0, -2)}${sealed.endsWith('AA') ? 'BB' : 'AA'}`;
    expect(() => box.open(changed)).toThrow();
  });

  it('refuses a value sealed with a different key', () => {
    const other = new AesGcmSecretBox(randomBytes(32));
    expect(() => box.open(other.seal('x'))).toThrow();
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => new AesGcmSecretBox(randomBytes(16))).toThrow(/32 bytes/);
  });

  it('refuses an unknown format', () => {
    expect(() => box.open('v2.abc')).toThrow(/Unrecognised/);
  });
});
