import type { SecretBox, SecretContext } from '../ports/secret-box.js';
import { Secret, SecretUnreadableError } from './secret.js';

/**
 * `reconnect` means that a secret is stored and cannot be opened, for example because the key was
 * replaced. It stays stored, so putting the right key back makes it work again.
 */
export type SecretState = 'none' | 'stored' | 'reconnect';

export type OpenedSecret =
  { readonly state: 'stored'; readonly secret: Secret } | { readonly state: 'none' | 'reconnect' };

export function openSecret(
  box: SecretBox,
  sealed: string | undefined,
  context: SecretContext,
): OpenedSecret {
  if (sealed === undefined) return { state: 'none' };
  try {
    return { state: 'stored', secret: new Secret(box.open(sealed, context)) };
  } catch (error) {
    if (error instanceof SecretUnreadableError) return { state: 'reconnect' };
    throw error;
  }
}
