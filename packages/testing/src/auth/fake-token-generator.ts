import { Secret, type TokenGenerator } from '@unlisted/core';

/** Predictable tokens: token-1, token-2, and so on. Their hashes do not contain them. */
export class FakeTokenGenerator implements TokenGenerator {
  private count = 0;
  private readonly hashes = new Map<string, string>();

  newToken(): Secret {
    this.count += 1;
    return new Secret(`token-${String(this.count)}`);
  }

  hashOf(token: Secret): string {
    const known = this.hashes.get(token.reveal());
    if (known !== undefined) return known;
    const hash = `hash-${String(this.hashes.size + 1)}`;
    this.hashes.set(token.reveal(), hash);
    return hash;
  }
}
