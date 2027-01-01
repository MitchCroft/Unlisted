import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  check,
  list,
  longText,
  object,
  oneOf,
  optional,
  text,
  wholeNumber,
  yesOrNo,
  type Meant,
} from './shape.js';

const letter = object({
  name: text(5),
  size: wholeNumber(1, 9),
  way: oneOf('mail', 'form'),
  isDone: yesOrNo,
  note: optional(text(3, 0)),
  parts: list(object({ at: text(2) }), 2),
});
const good = { name: 'abc', size: 2, way: 'mail', isDone: false, parts: [{ at: 'x' }] };

const problemsOf = (value: unknown): readonly { field: string; message: string }[] => {
  const result = check(letter, value);
  return result.ok ? [] : result.problems;
};

describe('[http-messages] a shape checks what comes from outside', () => {
  it('gives the type that it checks', () => {
    expectTypeOf<Meant<typeof letter>>().branded.toEqualTypeOf<{
      readonly name: string;
      readonly size: number;
      readonly way: 'mail' | 'form';
      readonly isDone: boolean;
      readonly note?: string;
      readonly parts: readonly { readonly at: string }[];
    }>();
  });

  it('takes what fits, with and without what is optional, and changes nothing', () => {
    expect(check(letter, good)).toEqual({ ok: true, value: good });
    expect(problemsOf({ ...good, note: '' })).toEqual([]);
  });

  it.each([
    ['a number for a text', { name: 5 }, 'name', 'text'],
    ['nothing for a text', { name: null }, 'name', 'text'],
    ['a text for a number', { size: '2' }, 'size', 'whole number'],
    ['half a number', { size: 1.5 }, 'size', 'whole number'],
    ['no number', { size: NaN }, 'size', 'whole number'],
    ['a text for yes or no', { isDone: 'true' }, 'isDone', 'yes or no'],
    ['another choice', { way: 'fax' }, 'way', 'choices'],
    ['a text for a list', { parts: 'x' }, 'parts', 'list'],
    ['a list for a group', { parts: [[]] }, 'parts.0', 'group'],
    ['a gap in a list', { parts: Array(1) }, 'parts.0', 'group'],
    ['a missing one inside', { parts: [{ at: 'x' }, {}] }, 'parts.1.at', 'missing'],
    ['an unset optional one', { note: undefined }, 'note', 'text'],
    ['a text too long', { name: 'abcdef' }, 'name', 'too long'],
    ['an empty text', { name: '' }, 'name', 'too short'],
    ['a number too small', { size: 0 }, 'size', 'too small'],
    ['a number too large', { size: 10 }, 'size', 'too large'],
    ['a list too long', { parts: [{ at: 'x' }, { at: 'x' }, { at: 'x' }] }, 'parts', 'too long'],
    ['one more field', { more: 1 }, '', 'not known'],
    ['a field that every object has', { toString: 'x' }, '', 'not known'],
  ])('refuses %s', (_, change, field, message) => {
    expect(problemsOf({ ...good, ...change })).toEqual([
      { field, message: expect.stringContaining(message) as string },
    ]);
  });

  it('refuses a field that is only inherited, and one called __proto__', () => {
    expect(problemsOf(Object.create(good))).toHaveLength(5);
    const sent: unknown = JSON.parse(`{"__proto__":{"x":1},${JSON.stringify(good).slice(1)}`);
    expect(problemsOf(sent)).toHaveLength(1);
  });

  it.each([undefined, null, [], 'x', 5])('refuses %j as a whole', (value) => {
    expect(problemsOf(value)).toEqual([
      { field: '', message: expect.stringContaining('group') as string },
    ]);
  });

  it('counts a sign outside the first 65,536 as one', () => {
    expect(problemsOf({ ...good, name: '\u{1f4ee}'.repeat(5) })).toEqual([]);
    expect(problemsOf({ ...good, name: '\u{1f4ee}'.repeat(6) })).toHaveLength(1);
  });

  it('names the field, and repeats nothing that was sent', () => {
    const sent = { name: 'hunter2-hunter2', way: 'hunter2', hunter2: 1 };
    expect(JSON.stringify(problemsOf(sent))).not.toContain('hunter2');
  });

  it('stops after 20 problems', () => {
    const result = check(list(yesOrNo, 1000), Array(1000).fill('x'));
    expect(result.ok ? [] : result.problems).toHaveLength(20);
  });
});

describe('[http-messages] a text of many lines', () => {
  const problem = (value: string) => {
    const result = check(object({ text: longText(20) }), { text: value });
    return result.ok ? undefined : result.problems[0]?.message;
  };

  it('can have lines, tabs, and letters and pictures of any kind', () => {
    for (const good of [
      'a',
      'a\fb',
      ' a\r\n\tb ',
      '\u0085a',
      '護照 😀',
      '\u202ea',
      'x'.repeat(20),
    ]) {
      expect(problem(good), JSON.stringify(good)).toBeUndefined();
    }
  });

  it('has something in it, and nothing that no person types', () => {
    const controls = [0, 7, 8, 11, 14, 27, 31, 127, 128, 132, 134, 155, 159];
    const odd = controls.map((code) => `a${String.fromCharCode(code)}b`);
    for (const bad of [' \n ', ' \f ', ...odd, 'a\ud800', '\udc00a']) {
      expect(problem(bad), JSON.stringify(bad)).toContain('This is empty, or has a character');
    }
    expect(problem('')).toBeDefined();
    expect(problem('x'.repeat(21))).toBe('This is too long');
  });
});
