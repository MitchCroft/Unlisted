import type { AccountId, PersonId } from '../ids.js';

/**
 * What a secret is for: the kind of record that holds it, the record, and who owns it. It is not
 * secret itself. A new kind of secret adds a member here.
 */
export type SecretContext =
  | {
      readonly kind: 'mail-connection';
      readonly personId: PersonId;
      readonly connectionId: string;
    }
  | {
      readonly kind: 'notification-channel';
      readonly accountId: AccountId;
      readonly channelId: string;
    }
  | { readonly kind: 'auth-provider'; readonly providerId: string };

/**
 * Encrypts and decrypts the small set of stored credentials (mail passwords, notification tokens).
 * Design: AES-256-GCM with one server-held master key, credentials only (docs/design.md,
 * Encryption at rest). Callers store only the returned string and never log plaintext.
 *
 * A sealed value opens only with the context it was sealed with. Build the context for `open` from
 * who is asking and what for, not from anything stored beside the value.
 */
export interface SecretBox {
  seal(plaintext: string, context: SecretContext): string;
  /** Throws `SecretUnreadableError` for another key, another context or a changed value. */
  open(sealed: string, context: SecretContext): string;
}
