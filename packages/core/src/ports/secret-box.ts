/**
 * Encrypts and decrypts the small set of stored credentials (mail passwords, notification tokens).
 * Design: AES-256-GCM with one server-held master key, credentials only (docs/design.md,
 * Encryption at rest). Callers store only the returned string and never log plaintext.
 */
export interface SecretBox {
  seal(plaintext: string): string;
  open(sealed: string): string;
}
