import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { SecretUnreadableError, type SecretBox, type SecretContext } from '@unlisted/core';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';

/**
 * Credentials-only encryption with AES-256-GCM and one server-held master key
 * (docs/design.md, Encryption at rest). Output format: `v1.<base64url iv|tag|ciphertext>`.
 * A fresh random IV is used for every call, and any change to the bytes it holds fails to open. (The
 * base64 decoder ignores a few characters, such as spaces; they change nothing.) The context is
 * authenticated with it, so a value copied to another record or person fails too.
 */
export class AesGcmSecretBox implements SecretBox {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== KEY_BYTES) {
      throw new Error(`The master key must be exactly ${String(KEY_BYTES)} bytes`);
    }
    this.key = Buffer.from(key);
  }

  seal(plaintext: string, context: SecretContext): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(associatedData(context));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${VERSION}.${Buffer.concat([iv, tag, encrypted]).toString('base64url')}`;
  }

  open(sealed: string, context: SecretContext): string {
    const [version, payload, ...rest] = sealed.split('.');
    if (version !== VERSION || payload === undefined || rest.length > 0) {
      throw new SecretUnreadableError('Unrecognised secret format');
    }
    const raw = Buffer.from(payload, 'base64url');
    if (raw.length < IV_BYTES + TAG_BYTES) {
      throw new SecretUnreadableError('Secret is too short');
    }
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const encrypted = raw.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(associatedData(context));
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    } catch {
      // The reason cannot be known: another key, another context and a changed value look the same.
      throw new SecretUnreadableError('The secret does not open with this key for this use');
    }
  }
}

/**
 * The context as bytes, checked by the cipher but not stored. As JSON, no two contexts can give the
 * same bytes. Changing this makes every stored secret unreadable, so it would need a new version.
 */
function associatedData(context: SecretContext): Buffer {
  return Buffer.from(JSON.stringify([VERSION, context.kind, ...owner(context)]), 'utf8');
}

function owner(context: SecretContext): readonly string[] {
  switch (context.kind) {
    case 'mail-connection':
      return [context.personId, context.connectionId];
    case 'notification-channel':
      return [context.accountId, context.channelId];
    case 'auth-provider':
      return [context.providerId];
    case 'service-session':
      return [context.accountId, context.tokenHash];
  }
}
