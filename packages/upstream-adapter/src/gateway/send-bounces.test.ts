import { asRequestRef } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { doubtfulBounces, isRefusingAddresses, type Tried } from './send-bounces.js';

/** One word for each letter: `sent`, `refused` for its text, or the address that was refused. */
const tried = (words: string): Tried[] =>
  words
    .split(' ')
    .filter(Boolean)
    .map((word, at) => {
      const ref = asRequestRef(`req-${at.toString(16).padStart(8, '0')}`);
      if (word === 'sent' || word === 'refused')
        return { ref, to: `other-${String(at)}`, fate: word };
      return { ref, to: word, fate: 'bounced' };
    });

describe('[failure-contract] whether an address that was refused may exist', () => {
  it.each([
    // The mail server took nothing at all.
    ['a', 'a', true],
    ['a b c', 'a b c', true],
    // It took one, so a single refusal is about the address.
    ['sent a', '', false],
    ['a sent', '', false],
    ['refused a', '', false],
    ['sent a sent b', '', false],
    // Two in a row are not.
    ['sent a b', 'a b', true],
    ['a b sent', 'a b', false],
    ['sent a refused b c sent d', 'b c', false],
    ['a b sent c d', 'a b c d', true],
    // The same address twice is one.
    ['sent a a', '', false],
    ['sent a a b', 'a a b', true],
    ['', '', false],
    ['sent sent refused', '', false],
  ])('after "%s" it may for "%s", and going on is wrong: %s', (words, doubtful, isRefusing) => {
    const all = tried(words);
    expect(doubtfulBounces(all).map(({ to }) => to)).toEqual(doubtful.split(' ').filter(Boolean));
    expect(isRefusingAddresses(all)).toBe(isRefusing);
  });
});
