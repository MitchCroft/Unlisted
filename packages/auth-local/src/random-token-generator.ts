import { createHash, randomBytes } from 'node:crypto';
import { Secret, type TokenGenerator } from '@unlisted/core';

const BYTES = 32;

/** Tokens of 256 random bits. */
export class RandomTokenGenerator implements TokenGenerator {
  newToken(): Secret {
    return new Secret(randomBytes(BYTES).toString('base64url'));
  }

  /** Fast is fine here, unlike for a password: nobody can try all random tokens to find the one. */
  hashOf(token: Secret): string {
    return createHash('sha256').update(token.reveal()).digest('base64url');
  }
}
