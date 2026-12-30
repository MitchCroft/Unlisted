import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sandboxRefusal } from './refusal.js';

const NO_SUPPORT = 100;
const NOT_SAFE = 101;
const said = (sentence: string): string => `sandbox: ${sentence}\n`;

describe('[failure-contract] why the launcher did not start a job', () => {
  it('tells a system that lacks something from anything else that is wrong', () => {
    const lacking = 'this kernel cannot filter system calls';
    expect(sandboxRefusal(NO_SUPPORT, said(lacking))).toEqual({
      outcome: 'no-support',
      reason: lacking,
    });
    const wrong = "the job's folder must belong to its user and be closed to all others";
    expect(sandboxRefusal(NOT_SAFE, said(wrong))).toEqual({ outcome: 'failed', reason: wrong });
  });

  it('gives the code of the system for a step that failed', () => {
    expect(sandboxRefusal(NOT_SAFE, said("could not open the job's folder: EACCES"))).toEqual({
      outcome: 'failed',
      reason: "could not open the job's folder: EACCES",
    });
  });

  it.each([0, 1, 3, 102, null])('is not what happened when a job ends with %j', (code) => {
    const text = said('this kernel cannot filter system calls');
    expect(sandboxRefusal(code, text)).toBeUndefined();
  });

  // A job can end like that too, and print what it knows about a person.
  it.each([
    ['nothing', ''],
    ['other words', said('Zoë Example lives here')],
    ['more than a sentence of the launcher', said('this kernel cannot filter system calls, Zoë')],
    ['a step that the launcher does not have', said('could not find Zoë: EACCES')],
    ['a code that the system does not have', said("could not open the job's folder: ZOE")],
    ['more after the code', said("could not open the job's folder: EACCES: Zoë")],
    ['a name that every object has', said("could not open the job's folder: constructor")],
    ['a sentence without its beginning', 'this kernel cannot filter system calls\n'],
  ])('passes on no words but those of the launcher: %s', (_, text) => {
    const refusal = sandboxRefusal(NOT_SAFE, text);
    expect(refusal).toEqual({ outcome: 'failed', reason: 'the launcher gave no reason' });
  });

  it('finds the sentence among other lines, and takes the first one that it knows', () => {
    const text = `Zoë\n${said('Zoë')}${said('the limits do not hold: this process can still read /proc')}`;
    expect(sandboxRefusal(NOT_SAFE, text + said('Python must be started with -I and -S'))).toEqual({
      outcome: 'failed',
      reason: 'the limits do not hold: this process can still read /proc',
    });
  });
});

// The launcher is Python, so nothing else would notice that a sentence was changed on one side only.
describe('[failure-contract] the sentences of the launcher', () => {
  const source = readFileSync(new URL('./launcher.py', import.meta.url), 'utf8');
  /** Every text that stands as the first argument of this function, with the kind of its quotes. */
  const textsOf = (name: string): string[] =>
    [...source.matchAll(new RegExp(`${name}\\(\\s*f?(?:'([^'\\n]*)'|"([^"\\n]*)")`, 'g'))].map(
      ([, single, double]) => single ?? double ?? '',
    );
  const missing = [...source.matchAll(/missing = '([^']*)'/g)].map(([, text = '']) => text);
  const attempts = textsOf('must_fail');
  const steps = textsOf('step');
  const sentences = [...textsOf('NotSafe'), ...textsOf('NoSupport')].flatMap((text) =>
    text.includes('{missing}')
      ? missing.map((what) => text.replace('{missing}', what))
      : text.includes('{what}: ')
        ? steps.map((what) => text.replace('{what}', what))
        : text.includes('{what}')
          ? attempts.map((what) => text.replace('{what}', what))
          : [text],
  );
  const written = sentences.map((text) => text.replace(/\{name_of\([^}]*\)\}$/, 'EPERM'));

  it('are found by this test', () => {
    expect(missing).toHaveLength(3);
    expect(attempts.length).toBeGreaterThanOrEqual(5);
    expect(steps.length).toBeGreaterThanOrEqual(10);
    // Each one that is raised, and each step in the place of one.
    const raised = [...source.matchAll(/raise (?:NotSafe|NoSupport)\(/g)].length;
    expect(written).toHaveLength(raised - 3 + missing.length + attempts.length + steps.length);
    for (const text of written) expect(text).not.toMatch(/[{}]/);
  });

  it.each(written)('are known to the app: %s', (sentence) => {
    expect(sandboxRefusal(NOT_SAFE, said(sentence))).toEqual({
      outcome: 'failed',
      reason: sentence,
    });
  });

  it('are known also for an error that nobody has foreseen', () => {
    expect(source).toContain("f'{type(problem).__name__} while the limits were set'");
    const reason = 'KeyError while the limits were set';
    expect(sandboxRefusal(NOT_SAFE, said(reason))).toEqual({ outcome: 'failed', reason });
    expect(sandboxRefusal(NOT_SAFE, said('Zoe while the limits were set'))).toMatchObject({
      reason: 'the launcher gave no reason',
    });
  });
});
