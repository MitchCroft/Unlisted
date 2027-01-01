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

  const mail = (personId: string, connectionId: string): SecretContext => ({
    kind: 'mail-connection',
    personId: asPersonId(personId),
    connectionId,
  });
  const channel = (accountId: string, channelId: string): SecretContext => ({
    kind: 'notification-channel',
    accountId: asAccountId(accountId),
    channelId,
  });
  const provider = (providerId: string): SecretContext => ({ kind: 'auth-provider', providerId });
  const signedIn = (accountId: string, tokenHash: string): SecretContext => ({
    kind: 'service-session',
    accountId: asAccountId(accountId),
    tokenHash,
  });

  // Each pair differs in one part only, so leaving that part out of what is tied fails its test.
  it.each<[string, SecretContext, SecretContext]>([
    ['another person', mail('a', '1'), mail('b', '1')],
    ['another mailbox of the same person', mail('a', '1'), mail('a', '2')],
    ['another account', channel('a', '1'), channel('b', '1')],
    ['another channel of the same account', channel('a', '1'), channel('a', '2')],
    ['another login provider', provider('1'), provider('2')],
    ['a session of another account', signedIn('a', '1'), signedIn('b', '1')],
    ['another session of the same account', signedIn('a', '1'), signedIn('a', '2')],
    ['another purpose with the same ids', mail('a', '1'), channel('a', '1')],
    ['a session with the ids of a channel', channel('a', '1'), signedIn('a', '1')],
    ['mailbox ids that are the same when joined', mail('a', 'bc'), mail('ab', 'c')],
    ['channel ids that are the same when joined', channel('a', 'bc'), channel('ab', 'c')],
    ['ids that hold a separator', mail('a","b', 'c'), mail('a', 'b","c')],
  ])('does not open for %s', (_case, sealedFor, other) => {
    const sealed = box.seal('app-password-123', sealedFor);
    expect(() => box.open(sealed, other)).toThrow(SecretUnreadableError);
    expect(box.open(sealed, { ...sealedFor })).toBe('app-password-123');
  });

  // Values as an installation has them stored. If this fails, everybody would have to reconnect: a
  // changed format needs a new version, and this one must still open.
  it.each<[string, SecretContext]>([
    [
      'v1.HPiN05BVSw0crbdM3cJow5uCcxZgqktKFx8w4H_lbwXuWyfLoTuNc5eH85c',
      mail('person-1', 'record-1'),
    ],
    [
      'v1.bJhjoZ9qBCJwc8SYFcQnDIQWx-e-iSee2uv8SGOdBruZuglT5vJ0FUbh1_U',
      channel('account-1', 'record-1'),
    ],
    ['v1.66ouwvFwPeT9OCbA8r2VCiZHAW7VDKNaLKQs8lXF3OWagz0oCTZ9fGG0Od8', provider('record-1')],
    [
      'v1.XhU3pp_Vwq-rVw5QvYRhAGsvcldug6AnIKrFK5vKuxyEz5tGSdmE4pfgbLw',
      signedIn('account-1', 'record-1'),
    ],
  ])('still opens what version 1 stored: %#', (sealed, context) => {
    const stored = new AesGcmSecretBox(Buffer.alloc(32, 7));
    expect(stored.open(sealed, context)).toBe('synthetic-secret');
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
