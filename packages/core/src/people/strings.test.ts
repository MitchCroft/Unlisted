import { describe, expect, it } from 'vitest';
import * as mail from '../mail/strings.js';
import { Problems, withoutFieldName } from './problems.js';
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

describe('[status-labels] the names of the fields', () => {
  it('are those of the approved screens', () => {
    expect(people.FIELD_NAMES).toMatchObject({
      startingSet: 'Which companies',
      workContacts: 'Also companies that sell work contact details',
      replyOnly: 'I use the first address only for these requests',
      consent: 'Your agreement',
      city: 'Town or city',
    });
    expect(people.PROBLEMS.noCity).toBe('Enter your town or city. The letters state it.');
  });

  it('are the same in the settings, but for the choice of companies', () => {
    expect(people.FIELD_NAMES_IN_SETTINGS).toEqual({
      ...people.FIELD_NAMES,
      startingSet: 'Who gets a letter',
    });
  });
});

describe('[status-labels] a problem at its field', () => {
  it('does not name the field again', () => {
    const problems = new Problems();
    problems.add('city', 'noCity');
    expect(problems.list[0]?.message).toBe(`Town or city: ${people.PROBLEMS.noCity}`);
    expect(withoutFieldName(problems.list[0]?.message ?? '')).toBe(people.PROBLEMS.noCity);
    expect(withoutFieldName('This is too long')).toBe('This is too long');
    const host = mail.FIELD_NAMES['sending.host'];
    expect(withoutFieldName(`${host}: ${mail.PROBLEMS.host}`)).toBe(mail.PROBLEMS.host);
  });
});
