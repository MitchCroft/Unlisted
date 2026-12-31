import { Secret } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { RandomTokenGenerator } from './random-token-generator.js';

describe('[sessions] a token', () => {
  const tokens = new RandomTokenGenerator();

  it('has 256 random bits, and can stand in a cookie or a link', () => {
    const made = Array.from({ length: 1000 }, () => tokens.newToken().reveal());
    expect(new Set(made).size).toBe(1000);
    for (const token of made) {
      expect(token).toMatch(/^[\w-]{43}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    }
    // No place in it is always the same.
    for (let place = 0; place < 43; place += 1) {
      expect(new Set(made.map((token) => token[place])).size).toBeGreaterThan(10);
    }
  });

  it('is stored as its SHA-256', () => {
    // From the examples of the standard.
    expect(Buffer.from(tokens.hashOf(new Secret('abc')), 'base64url').toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const token = tokens.newToken();
    expect(tokens.hashOf(token)).toBe(tokens.hashOf(new Secret(token.reveal())));
    expect(tokens.hashOf(token)).not.toContain(token.reveal());
  });
});
