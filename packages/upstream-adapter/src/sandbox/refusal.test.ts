import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { leftAFolder, leftOver, sandboxRefusal } from './refusal.js';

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

  // Python knows more names than Node. launcher.test.ts compares all of them.
  it('gives also a code that is rare, such as the one for a damaged disk', () => {
    const reason = "could not close the folders in the job's folder: EUCLEAN";
    expect(sandboxRefusal(NOT_SAFE, said(reason))).toEqual({ outcome: 'failed', reason });
  });

  // Python itself says that. There is no code, because nothing of the launcher ran.
  it.each([
    "/usr/bin/python3: can't open file '/srv/Zoë/sandbox/launcher.py': [Errno 2] No such file or directory",
    "python3.11: can't open file '/launcher.py': [Errno 13] Permission denied",
  ])('says when the launcher itself is missing, without its path: %s', (line) => {
    expect(sandboxRefusal(2, `${line}\n`)).toEqual({
      outcome: 'failed',
      reason: 'Python could not open the launcher, which is a part of Unlisted',
    });
  });

  it.each([
    [2, 'usage: fuck_data_brokers [-h]\n'],
    [2, "/usr/bin/python3: can't open file '/made-up/other.py': [Errno 2] No such file\n"],
    [1, "/usr/bin/python3: can't open file '/made-up/launcher.py': [Errno 2] No such file\n"],
  ])('does not take another end for that: %i, %j', (code, text) => {
    expect(sandboxRefusal(code, text)).toBeUndefined();
  });

  it('reads how many files of an earlier job were removed or are still there, and nothing else', () => {
    const removed = said('files that an earlier job left were removed: 3');
    const left = said('files that an earlier job left are still there: 20');
    expect(leftOver(removed + left)).toEqual({ removed: 3, stillThere: 20, failed: false });
    const failed = said('an error ended the look for files that an earlier job left');
    expect(leftOver(removed + failed)).toEqual({ removed: 3, stillThere: 0, failed: true });
    expect(leftOver(said('Zoë'))).toEqual({ removed: 0, stillThere: 0, failed: false });
    // A job could print this too.
    const wrong = removed.replace('3', '3 of Zoë') + left.replace('20', '9'.repeat(400));
    expect(leftOver(wrong)).toEqual({ removed: 0, stillThere: 0, failed: false });
  });

  it('says whether a folder was left as it is, which is no reason for a job not to start', () => {
    const left = said(
      "a folder in the job's folder was left as it is, because the app may not change it",
    );
    expect(leftAFolder(left)).toBe(true);
    expect(leftAFolder(said('Zoë'))).toBe(false);
    const wrong = "could not open the job's folder: EACCES";
    expect(sandboxRefusal(NOT_SAFE, left + said(wrong))).toEqual({
      outcome: 'failed',
      reason: wrong,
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

  it('are known when they say how many files of an earlier job there were', () => {
    const counts = textsOf('say').filter((text) => text.includes(': {'));
    expect(counts.map((text) => leftOver(said(text.replace(/\{[^}]*\}/, '12'))))).toEqual([
      { removed: 12, stillThere: 0, failed: false },
      { removed: 0, stillThere: 12, failed: false },
    ]);
  });

  it('are known when they do not come from the launcher itself or do not stop the job', () => {
    const [lacks, left, failed, ...more] = textsOf('say').filter((text) => !/[{}]/.test(text));
    expect(more).toEqual([]);
    expect(sandboxRefusal(NOT_SAFE, said(lacks ?? ''))).toMatchObject({ reason: lacks });
    expect(leftAFolder(said(left ?? ''))).toBe(true);
    expect(leftOver(said(failed ?? ''))).toMatchObject({ failed: true });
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
