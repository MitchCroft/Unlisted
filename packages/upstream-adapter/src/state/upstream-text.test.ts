import { describe, expect, it } from 'vitest';
import { asUpstreamUses, isShownWhole } from './upstream-text.js';

// live-upstream.test.ts of the gateway compares a few of these with what the mail server gets.
describe('[state-contract] a text as upstream uses it', () => {
  it('has a space for each control character but a tab and a line break, and nothing else changed', () => {
    const codes = Array.from({ length: 0x3000 }, (_, code) => code);
    const changed = codes.filter((code) => {
      const used = asUpstreamUses(`a${String.fromCharCode(code)}b`);
      if (used === 'a b' && code !== 0x20) return true;
      if (used !== 'ab') expect(used).toBe(`a${String.fromCharCode(code)}b`);
      return false;
    });
    expect(changed).toEqual([
      ...codes.slice(0x00, 0x09),
      ...codes.slice(0x0b, 0x20),
      ...codes.slice(0x7f, 0xa0),
    ]);
  });

  it('has none of the marks that turn letters around', () => {
    const marks = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
    expect(asUpstreamUses(`Z${marks}oë \u{1f600} 日本`)).toBe('Zoë \u{1f600} 日本');
  });

  it('keeps half a character as it is, so that it can be refused', () => {
    expect(asUpstreamUses('a\ud83d')).toBe('a\ud83d');
  });
});

describe('[state-contract] whether a person sees all of an address', () => {
  it.each(['\n', '\u0085', '\u200b', '\u202e', '\u2028', '\u2029', '\ue000', '\ud800'])(
    'is false with the character %j in it',
    (character) => {
      expect(isShownWhole(`a${character}b@example.org`)).toBe(false);
    },
  );

  it.each(['', ' ', 'é', '日本', '\u{1f600}', '\u0378'])('is true with %j in it', (text) => {
    expect(isShownWhole(`a${text}b@example.org`)).toBe(true);
  });
});
