import { describe, expect, it } from 'vitest';
import { asRequestRef } from '../ids.js';
import { areSameLetters, type WaitingLetter } from './upstream.js';

const letter: WaitingLetter = {
  ref: asRequestRef('req-1'),
  kind: 'first-letter',
  brokerName: 'Alpha Synthetic',
  to: 'privacy@alpha.example.org',
  subject: 'Subject',
  text: 'Text',
  byHandOnly: false,
};
const answer: WaitingLetter = { ...letter, followUp: 'answer-wants_id', kind: 'answer' };
const other: WaitingLetter = { ...letter, ref: asRequestRef('req-2') };

/** The same letter, with its properties the other way round. */
const turned = (from: WaitingLetter): WaitingLetter =>
  Object.fromEntries(Object.entries(from).reverse()) as unknown as WaitingLetter;

describe('[consent-send-queue] whether two lists have the same letters', () => {
  it('goes by what is in each letter, not by the order of the letters or of their properties', () => {
    expect(JSON.stringify(turned(letter))).not.toBe(JSON.stringify(letter));
    expect(areSameLetters([], [])).toBe(true);
    expect(areSameLetters([letter, answer, other], [other, turned(answer), turned(letter)])).toBe(
      true,
    );
  });

  it('takes a property that is left out for one that is undefined', () => {
    const spelled = { ...letter, followUp: undefined } as unknown as WaitingLetter;
    expect(areSameLetters([letter], [spelled])).toBe(true);
  });

  it.each<Partial<WaitingLetter>>([
    { ref: asRequestRef('req-9') },
    { followUp: 'reminder' },
    { kind: 'other' },
    { brokerName: 'Alpha' },
    { to: 'privacy@alpha.example.com' },
    { subject: 'Subject ' },
    { text: 'text' },
    { byHandOnly: true },
  ])('sees a difference in one of them: %o', (change) => {
    expect(areSameLetters([letter, other], [{ ...letter, ...change }, other])).toBe(false);
    expect(areSameLetters([{ ...letter, ...change }, other], [letter, other])).toBe(false);
  });

  it('sees a letter that is missing, new or there twice', () => {
    expect(areSameLetters([letter], [letter, other])).toBe(false);
    expect(areSameLetters([letter, other], [letter])).toBe(false);
    expect(areSameLetters([letter, letter], [letter, other])).toBe(false);
    expect(areSameLetters([letter, other], [letter, letter])).toBe(false);
    expect(areSameLetters([letter, letter], [letter, letter])).toBe(false);
  });
});
