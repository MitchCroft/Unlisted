import type { TextHash } from '@unlisted/core';
import { testHash } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { NodeTextHash } from './node-text-hash.js';

const hashes: readonly (readonly [string, TextHash])[] = [
  ['the app', new NodeTextHash()],
  ['the tests', testHash],
];

describe.each(hashes)('[review-approve] the fingerprints of %s', (_name, hash) => {
  it('are SHA-256 sums of the text in UTF-8', () => {
    // The examples of the standard (FIPS 180-4) and one with letters outside ASCII.
    expect(hash.sha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(hash.sha256('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(hash.sha256('é')).toBe(
      '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c',
    );
  });
});
