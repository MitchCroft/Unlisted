import { describe, expect, it } from 'vitest';
import * as mail from '../mail/strings.js';
import * as people from './strings.js';

/** Every sentence in what a module of texts gives, also in lists and records within it. */
function sentencesIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(sentencesIn);
}

describe('[plain-language] what a person reads about details and mail settings', () => {
  it.each([
    ['details', people, people.PROBLEMS.noName],
    ['mail settings', mail, mail.PROBLEMS.noUsername],
  ])('calls the brokers "companies", as every screen does: %s', (_what, texts, oneOfThem) => {
    const sentences = sentencesIn(texts);
    expect(sentences).toContain(oneOfThem);
    expect(sentences.filter((sentence) => /broker/i.test(sentence))).toEqual([]);
  });
});
