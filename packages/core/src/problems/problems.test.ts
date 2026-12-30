import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PROBLEM_CODES, ProblemError, problemCodeOf } from './problems.js';

const codes = Object.keys(PROBLEM_CODES);
const sentences = Object.values(PROBLEM_CODES);

describe('[error-codes] the list of codes', () => {
  it('has an area and a number of two digits in each code', () => {
    for (const code of codes) expect(code).toMatch(/^[A-Z]{3,}-\d{2}$/);
  });

  // The compiler refuses a code that is there twice. A gap means that one was taken out, and then
  // its number could be given to another problem.
  it('counts from 01 in each area, without a gap', () => {
    const last = new Map<string, number>();
    for (const code of codes) {
      const [area = '', number] = code.split('-');
      const next = (last.get(area) ?? 0) + 1;
      expect(Number(number), code).toBe(next);
      last.set(area, next);
    }
  });

  it('has a sentence of its own for each code, on one line and without a full stop', () => {
    expect(new Set(sentences).size).toBe(sentences.length);
    for (const sentence of sentences) expect(sentence).toMatch(/^[A-Z][^\n:]+[^.\s]$/);
  });
});

describe('[error-codes] an error with a code', () => {
  it('keeps its message as it is', () => {
    const error = new ProblemError('START-07', 'made-up message');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('made-up message');
    expect(problemCodeOf(error)).toBe('START-07');
  });

  it('can be of a more specific class', () => {
    class MadeUpError extends ProblemError {}
    expect(problemCodeOf(new MadeUpError('START-01', 'made-up message'))).toBe('START-01');
  });

  it.each([
    ['another error', new Error('START-07')],
    ['an error with a code of the system', Object.assign(new Error('x'), { code: 'EACCES' })],
    ['a text', 'START-07'],
    ['nothing', undefined],
    ['null', null],
  ])('is the only thing with a code of its own: %s has the general one', (_what, thrown) => {
    expect(problemCodeOf(thrown)).toBe('APP-01');
  });
});

describe('[error-codes] the page docs/wiki/troubleshooting.md', () => {
  const page = readFileSync(
    new URL('../../../../docs/wiki/troubleshooting.md', import.meta.url),
    'utf8',
  );
  // Each heading of this level is an entry.
  const entries = page.split(/^(?=#{1,3} )/m).filter((part) => part.startsWith('### '));

  it('has an entry for each code, and none for anything else, with the same sentence', () => {
    expect(entries.map((entry) => entry.split('\n')[0])).toEqual(
      Object.entries(PROBLEM_CODES).map(([code, sentence]) => `### ${code}: ${sentence}`),
    );
  });

  it('says in each entry what it means, how to check and how to fix it', () => {
    for (const entry of entries) {
      expect(entry.match(/^\*\*.+?\*\*/gm), entry.split('\n')[0]).toEqual([
        '**What it means.**',
        '**How to check.**',
        '**How to fix it.**',
      ]);
    }
  });
});
