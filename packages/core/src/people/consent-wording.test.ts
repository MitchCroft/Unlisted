import { describe, expect, it } from 'vitest';
import { CONSENT_WORDINGS, wordingAsText, wordingIdOf } from './consent-wording.js';

describe('[consent] the text that somebody agrees to', () => {
  const { self, guardian } = CONSENT_WORDINGS;

  it.each(Object.values(CONSENT_WORDINGS))(
    'says what goes to companies, what never does, and what comes of it: $id',
    (wording) => {
      const text = wordingAsText(wording);
      expect(text).toContain(
        'Each company gets the name, the email addresses, the town, the state',
      );
      expect(text).toContain(
        'No company ever gets a street address, a birthday, a phone number or an identity document',
      );
      expect(text).toMatch(/Letters go in .* name and from .* mailbox\./);
      expect(text).toContain('You are responsible for them. Unlisted gives no legal advice.');
      expect(text).toMatch(/Some companies may have nothing about .* until the letter comes\./);
      expect(text).toContain('A company may send back a copy of what it holds.');
      expect(text).toContain('You can take this back at any time.');
      expect(text).toMatch(/\nI agree to this[^\n]*$/);
    },
  );

  it('shows a guardian the sentence that they agree to for somebody else, and nobody else', () => {
    expect(wordingAsText(guardian)).toContain(
      '“This is my own request about my own personal information”',
    );
    expect(self.notice).toBeUndefined();
  });

  // A record names the text by its id, so the same id must never stand for two texts.
  it('is known by its id: a new text needs a new one', () => {
    expect(wordingAsText(self)).toMatchInlineSnapshot(`
      "Letters go in your name and from your own mailbox. You are responsible for them. Unlisted gives no legal advice.
      Each company gets the name, the email addresses, the town, the state and the country.
      No company ever gets a street address, a birthday, a phone number or an identity document from Unlisted.
      Some companies may have nothing about you until the letter comes. To ask them, the letter has to say who you are.
      A company may send back a copy of what it holds. That can be more than the letter said.
      You can take this back at any time. Then nothing more goes. Letters that went cannot be called back.
      I agree to this"
    `);
    expect(self.id).toBe('self-1');
    expect(wordingAsText(guardian)).toMatchInlineSnapshot(`
      "The letters say “This is my own request about my own personal information”, in the name of the person above. You agree to that sentence for them.
      Letters go in this person’s name and from the mailbox. You are responsible for them. Unlisted gives no legal advice.
      Each company gets the name, the email addresses, the town, the state and the country.
      No company ever gets a street address, a birthday, a phone number or an identity document from Unlisted.
      Some companies may have nothing about this person until the letter comes. To ask them, the letter has to say who the person is.
      A company may send back a copy of what it holds. That can be more than the letter said.
      You can take this back at any time. Then nothing more goes. Letters that went cannot be called back.
      I agree to this for the person I look after"
    `);
    expect(guardian.id).toBe('guardian-1');
  });

  it('is found from the text that was stored, and an older one is not', () => {
    expect(wordingIdOf({ givenFor: 'self', wording: wordingAsText(self) })).toBe('self-1');
    expect(wordingIdOf({ givenFor: 'guardian', wording: wordingAsText(guardian) })).toBe(
      'guardian-1',
    );
    const older = wordingAsText({ ...self, yes: 'I agree' });
    expect(wordingIdOf({ givenFor: 'self', wording: older })).toBeUndefined();
    // The words for somebody themselves say nothing about a child.
    expect(wordingIdOf({ givenFor: 'guardian', wording: wordingAsText(self) })).toBeUndefined();
  });
});
