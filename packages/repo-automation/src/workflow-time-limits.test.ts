import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const WORKFLOWS = new URL('../../../.github/workflows/', import.meta.url);

/** In minutes. A shorter limit could stop a slow run, and a longer one hardly helps when a run hangs. */
const SHORTEST = 5;
const LONGEST = 60;

/** The settings of each job, such as `runs-on`, with what stands behind them on the same line. */
type Jobs = ReadonlyMap<string, ReadonlyMap<string, string>>;

/**
 * Reads only as much YAML as the workflows here use: jobs two spaces in, and their settings four.
 * Anything else at those places throws, so that no job is overlooked because it is written in another
 * way. Text over several lines, such as a script, always stands further in than its setting.
 */
function readJobs(workflow: string): Jobs {
  const jobs = new Map<string, Map<string, string>>();
  let inJobs = false;
  let settings: Map<string, string> | undefined;
  for (const [index, line] of workflow.split(/\r?\n/).entries()) {
    if (/^\s*(#|$)/.test(line)) continue;
    const refuse = (): never => {
      throw new Error(
        `Cannot read line ${String(index + 1)}, so a job could be overlooked: ${line}`,
      );
    };
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    if (indent > 4 || (indent > 0 && !inJobs)) continue;

    const parts = /^ *([\w-]+):(?: +(.*))?$/.exec(line);
    const name = parts?.[1] ?? refuse();
    const value = (parts?.[2] ?? '').replace(/(^|\s+)#.*$/, '').trim();
    if (indent === 0) {
      inJobs = name === 'jobs';
      if (inJobs && value !== '') refuse();
    } else if (indent === 2) {
      if (value !== '' || jobs.has(name)) refuse();
      settings = new Map();
      jobs.set(name, settings);
    } else if (indent === 4 && settings?.has(name) === false) {
      settings.set(name, value);
    } else {
      refuse();
    }
  }
  if (jobs.size === 0) throw new Error('No job found');
  return jobs;
}

/** What is wrong with the time limits of a workflow, one line for each job. */
function timeLimitProblems(workflow: string): readonly string[] {
  return [...readJobs(workflow)].flatMap(([job, settings]) => {
    const limit = settings.get('timeout-minutes');
    const called = settings.get('uses');
    if (called !== undefined) {
      if (limit !== undefined) {
        return [`${job}: GitHub allows no timeout-minutes on a job that calls a workflow`];
      }
      // The jobs of a workflow in this repository are checked in its own file.
      return /^(['"]?)\.\/\.github\/workflows\/[\w.-]+\.ya?ml\1$/.test(called)
        ? []
        : [`${job}: calls a workflow whose time limits cannot be checked here: ${called}`];
    }
    if (limit === undefined) {
      return [`${job}: has no timeout-minutes, so GitHub stops it only after 6 hours`];
    }
    return /^\d+$/.test(limit) && Number(limit) >= SHORTEST && Number(limit) <= LONGEST
      ? []
      : [
          `${job}: timeout-minutes is not a number from ${String(SHORTEST)} to ${String(LONGEST)}: ${limit}`,
        ];
  });
}

describe('[repo-automation] time limits of the GitHub workflows', () => {
  // GitHub reads both endings, and no folders below this one.
  const files = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name));

  it('finds the workflows', () => {
    expect(files).toEqual(expect.arrayContaining(['audit.yml', 'ci.yml', 'unblock.yml']));
  });

  it.each(files)('each job in %s has a sensible one', (file) => {
    expect(timeLimitProblems(readFileSync(new URL(file, WORKFLOWS), 'utf8'))).toEqual([]);
  });

  const workflow = (...lines: string[]): string =>
    ['name: Example', 'on:', '  push:', '', 'jobs:', ...lines, ''].join('\n');
  const job = (...settings: string[]): string =>
    workflow('  build:', ...settings.map((setting) => `    ${setting}`));

  it.each(['5', '45', '60', '45 # Longer than the slowest run'])('accepts %s', (limit) => {
    expect(timeLimitProblems(job('runs-on: ubuntu-latest', `timeout-minutes: ${limit}`))).toEqual(
      [],
    );
  });

  it.each(['0', '4', '61', '360', '-10', '4.5', '1e1', '', '# 45', '${{ vars.LIMIT }}', '*limit'])(
    'refuses "%s" as a limit',
    (limit) => {
      expect(timeLimitProblems(job(`timeout-minutes: ${limit}`))).toEqual([
        expect.stringContaining('build: timeout-minutes is not a number from 5 to 60'),
      ]);
    },
  );

  it('names each job without a limit, also beside one that has it', () => {
    const text = workflow(
      '  first:',
      '    runs-on: ubuntu-latest',
      '  second:',
      '    timeout-minutes: 10',
      '',
      '  # The last one',
      '  third: # with a comment',
      '    runs-on: ubuntu-latest',
      'env:',
      '  timeout-minutes: 10',
    );
    expect(timeLimitProblems(text)).toEqual([
      expect.stringMatching(/^first: has no timeout-minutes/),
      expect.stringMatching(/^third: has no timeout-minutes/),
    ]);
  });

  it('does not take a limit from a comment, a step or a script for that of the job', () => {
    const text = job(
      '# timeout-minutes: 10',
      'steps:',
      '  - run: |',
      '      timeout-minutes: 10',
      '    timeout-minutes: 10',
    );
    expect(timeLimitProblems(text)).toEqual([expect.stringContaining('has no timeout-minutes')]);
  });

  it.each(['./.github/workflows/tests.yml', "'./.github/workflows/tests.yaml' # Ours"])(
    'asks for no limit on a job that calls %s, and refuses one',
    (called) => {
      expect(timeLimitProblems(job(`uses: ${called}`))).toEqual([]);
      expect(timeLimitProblems(job(`uses: ${called}`, 'timeout-minutes: 10'))).toEqual([
        expect.stringContaining('GitHub allows no timeout-minutes'),
      ]);
    },
  );

  it('refuses a call to a workflow of another repository, whose limits nobody sees here', () => {
    expect(timeLimitProblems(job('uses: example/shared/.github/workflows/tests.yml@v1'))).toEqual([
      expect.stringContaining('cannot be checked here'),
    ]);
  });

  it.each([
    ['jobs on one line', 'jobs: { build: { runs-on: ubuntu-latest } }'],
    ['a job on one line', workflow('  build: { runs-on: ubuntu-latest }')],
    ['a job that repeats another', workflow('  build: *other')],
    ['a job with a quoted name', workflow('  "build":', '    runs-on: ubuntu-latest')],
    ['a quoted setting', job('"timeout-minutes": 10')],
    ['a setting given twice', job('timeout-minutes: 10', 'timeout-minutes: 300')],
    ['a job given twice', workflow('  build:', '    timeout-minutes: 10', '  build:')],
    ['other indentation', workflow('   build:', '      runs-on: ubuntu-latest')],
    ['a tab', workflow('\tbuild:')],
    ['a quoted list of jobs', '"jobs":\n  build:\n    runs-on: ubuntu-latest'],
  ])('stops at %s, instead of overlooking a job', (_, text) => {
    expect(() => timeLimitProblems(text)).toThrow('Cannot read line');
  });

  it('stops when it finds no job', () => {
    expect(() => timeLimitProblems('name: Example\n')).toThrow('No job found');
    expect(() => timeLimitProblems(workflow())).toThrow('No job found');
  });
});
