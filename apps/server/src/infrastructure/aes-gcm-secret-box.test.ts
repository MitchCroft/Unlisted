import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { asAccountId, asPersonId, SecretUnreadableError, type SecretContext } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { AesGcmSecretBox } from './aes-gcm-secret-box.js';

const mailbox: SecretContext = {
  kind: 'mail-connection',
  personId: asPersonId('person-1'),
  connectionId: 'record-1',
};

describe('[encryption-at-rest] AesGcmSecretBox', () => {
  const box = new AesGcmSecretBox(randomBytes(32));

  it('round-trips a secret', () => {
    expect(box.open(box.seal('app-password-123', mailbox), mailbox)).toBe('app-password-123');
  });

  it('does not put the plaintext in the stored value', () => {
    expect(box.seal('app-password-123', mailbox)).not.toContain('app-password-123');
  });

  it('uses a fresh IV, so the same secret seals differently each time', () => {
    expect(box.seal('same', mailbox)).not.toBe(box.seal('same', mailbox));
  });

  it('refuses a value that was changed', () => {
    const sealed = box.seal('app-password-123', mailbox);
    const changed = `${sealed.slice(0, -2)}${sealed.endsWith('AA') ? 'BB' : 'AA'}`;
    expect(() => box.open(changed, mailbox)).toThrow();
  });

  it('refuses a value sealed with a different key', () => {
    const other = new AesGcmSecretBox(randomBytes(32));
    expect(() => box.open(other.seal('x', mailbox), mailbox)).toThrow();
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => new AesGcmSecretBox(randomBytes(16))).toThrow(/32 bytes/);
  });

  it('refuses an unknown format', () => {
    expect(() => box.open('v2.abc', mailbox)).toThrow(/Unrecognised/);
  });

  it.each<[string, SecretContext]>([
    ['another person', { ...mailbox, personId: asPersonId('person-2') }],
    ['another mailbox of the same person', { ...mailbox, connectionId: 'record-2' }],
    [
      'a notification channel with the same ids',
      {
        kind: 'notification-channel',
        accountId: asAccountId('person-1'),
        channelId: 'record-1',
      },
    ],
    ['a login provider with the same id', { kind: 'auth-provider', providerId: 'record-1' }],
    [
      'ids that only read the same when joined',
      { ...mailbox, personId: asPersonId('person-1","record'), connectionId: '1' },
    ],
  ])('does not open for %s', (_case, context) => {
    const sealed = box.seal('app-password-123', mailbox);
    expect(() => box.open(sealed, context)).toThrow(SecretUnreadableError);
    expect(box.open(sealed, { ...mailbox })).toBe('app-password-123');
  });

  it.each<[string, (sealed: string) => string]>([
    ['cut off', (sealed) => sealed.slice(0, 20)],
    ['followed by more', (sealed) => `${sealed}.more`],
    ['of an unknown version', (sealed) => sealed.replace('v1', 'v9')],
    ['changed', (sealed) => sealed.replace(/.$/, (last) => (last === 'A' ? 'Q' : 'A'))],
    ['empty', () => ''],
  ])('says nothing about the value when it is %s', (_case, change) => {
    const sealed = box.seal('app-password-123', mailbox);
    const value = change(sealed);
    let error: unknown;
    try {
      box.open(value, mailbox);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SecretUnreadableError);
    const shown = inspect(error, { depth: null, showHidden: true });
    expect(shown).not.toContain('app-password-123');
    expect(shown).not.toContain(sealed.slice(3, 20));
  });
});
