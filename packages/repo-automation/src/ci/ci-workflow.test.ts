import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TEST_PARTS } from './test-parts.js';

const workflow = readFileSync(
  new URL('../../../../.github/workflows/ci.yml', import.meta.url),
  'utf8',
);

/**
 * The lines of each job, without comments. `workflow-time-limits.test.ts` stops at a job that is
 * written in another way than this expects.
 */
function readJobs(text: string): ReadonlyMap<string, string> {
  const lines = text.split('\n').filter((line) => !/^\s*#/.test(line));
  const [, ...jobs] = lines
    .slice(lines.indexOf('jobs:'))
    .join('\n')
    .split(/^ {2}(?=[\w-]+:$)/m);
  return new Map(jobs.map((job) => [job.slice(0, job.indexOf(':')), job]));
}

const stepsOf = (job: string): string[] => job.split(/^ {6}- /m).slice(1);

/** The name of a step, or all of it if it has none. */
const nameOf = (step: string): string => /^name: .*/.exec(step)?.[0] ?? step.trimEnd();

const checkout = 'uses: actions/checkout@v7\n        with:\n          persist-credentials: false';
const setUpNode = [
  'uses: actions/setup-node@v7',
  '        with:',
  '          node-version-file: .nvmrc',
  '          package-manager-cache: false',
].join('\n');

/** A second copy of the steps, on purpose: one that goes missing needs a look by whoever reviews that. */
const STEPS: Readonly<Record<string, readonly string[]>> = {
  static: [
    checkout,
    setUpNode,
    'run: npm ci',
    'run: npm run typecheck',
    'run: npm run lint',
    'run: npm run format:check',
    'run: npm run build -w @unlisted/web',
    'run: npx vitest run --project @unlisted/repo-automation src/ci/ci-workflow.test.ts',
  ],
  postgres: [
    checkout,
    setUpNode,
    'run: npm ci',
    'name: Test on a real Postgres 16 server',
    'name: Test on a real Postgres 19 server',
  ],
  tests: [
    'name: Read the disk in advance',
    checkout,
    setUpNode,
    'run: npm ci',
    'name: Install the pinned upstream release',
    'name: Test without a network',
  ],
  check: ['name: Every job has passed'],
};

// Also runs in the job `static`. So whichever job `check` no longer waits for, this fails in one that it
// still does.
describe('[repo-automation] the checks that run for each pull request', () => {
  const jobs = readJobs(workflow);
  const job = (name: string): string => jobs.get(name) ?? '';
  const steps = [...jobs.values()].flatMap(stepsOf);

  it('end with the check that the main branch asks for, which waits for every other job', () => {
    expect(jobs.size).toBeGreaterThan(1);
    expect([...jobs.keys()].at(-1)).toBe('check');
    // A name of its own would replace the name that the rule on the main branch looks for.
    expect(job('check')).not.toMatch(/^ {4}(name|strategy):/m);

    const needs = /^ {4}needs: \[(.*)\]$/m.exec(job('check'))?.[1]?.split(', ');
    expect(needs?.sort()).toEqual([...jobs.keys()].filter((name) => name !== 'check').sort());
  });

  it('pass only when each job says "success", also when one was skipped or cancelled', () => {
    expect(job('check')).toMatch(/^ {4}if: \$\{\{ always\(\) \}\}$/m);
    expect(stepsOf(job('check')).map((step) => step.trimEnd())).toEqual([
      [
        'name: Every job has passed',
        '        run: |',
        `          jq --raw-output 'to_entries[] | "\\(.key): \\(.value.result)"' <<< "$JOBS"`,
        `          jq --exit-status 'length > 0 and all(.[]; .result == "success")' <<< "$JOBS"`,
        '        env:',
        '          JOBS: ${{ toJSON(needs) }}',
      ].join('\n'),
    ]);
  });

  it('leave out no job or step, and hide no failure', () => {
    expect(
      Object.fromEntries([...jobs].map(([name, text]) => [name, stepsOf(text).map(nameOf)])),
    ).toEqual(STEPS);
    // Only the last job has a condition: to run always.
    expect(workflow.match(/^[\s-]*if:/gm)).toHaveLength(1);
    expect(workflow).not.toContain('continue-on-error');
    for (const step of steps) expect(step).not.toContain('||');
  });

  it('run every part of the tests', () => {
    const parts = [...TEST_PARTS.keys()].map((index) => String(index + 1));
    expect(job('tests')).toMatch(new RegExp(`^ {8}part: \\[${parts.join(', ')}\\]$`, 'm'));
    expect(job('tests')).not.toMatch(/^ +(include|exclude):/m);
    expect(job('tests')).toContain('PART: ${{ matrix.part }}');
    expect(job('tests')).toContain('PARTS: ${{ strategy.job-total }}');
  });

  it("run upstream's code only without a network, and nothing after it", () => {
    const withUpstream = [...jobs].filter(([, text]) => /upstream/i.test(text));
    expect(withUpstream.map(([name]) => name)).toEqual(['tests']);
    const last = stepsOf(job('tests')).at(-1);
    expect(last).toContain('UNLISTED_UPSTREAM_DIR: ${{ runner.temp }}/upstream');
    expect(last).toMatch(
      /^ {8}run: bash \.github\/scripts\/without-network\.sh npm test -- "--shard=\$PART\/\$PARTS"/m,
    );
    // Besides this test itself, the real servers are the only other place where tests run.
    const testing = steps.filter((step) => /npm (run )?test\b|vitest/.test(step));
    expect(testing.map(nameOf)).toEqual([
      STEPS['static']?.at(-1),
      'name: Test on a real Postgres 16 server',
      'name: Test without a network',
    ]);
  });

  it('install only the pinned file of upstream, and run none of its code for that', () => {
    const install = stepsOf(job('tests')).at(-2)?.trimEnd().split('\n').slice(1);
    expect(install).toEqual([
      '        run: |',
      '          npx tsx packages/upstream-adapter/src/install/cli.ts requirement > "$RUNNER_TEMP/upstream-requirements.txt"',
      '          python3 -I -m pip install --require-hashes --only-binary :all: --no-deps --no-compile \\',
      '            --target "$RUNNER_TEMP/upstream" -r "$RUNNER_TEMP/upstream-requirements.txt"',
    ]);
  });

  it('run the tests for a real Postgres on the oldest and the newest version, and allow none to be skipped', () => {
    const [oldest = '', newest = ''] = stepsOf(job('postgres')).slice(-2);
    const script = [
      '[ "${version%%.*}" = "$POSTGRES_MAJOR" ]',
      'npx vitest run --project @unlisted/db postgres-server \\',
      `jq --exit-status '.numTotalTests > 0 and .numPassedTests == .numTotalTests' "$results"`,
    ];
    expect(oldest).toContain('        run: &test-on-postgres |\n');
    for (const line of script) expect(oldest).toContain(`\n          ${line}\n`);
    expect(newest).toContain('        run: *test-on-postgres\n');
    for (const [step, major, port] of [
      [oldest, '16', '5432'],
      [newest, '19', '5433'],
    ] as const) {
      expect(step).toContain(`POSTGRES_MAJOR: ${major}\n`);
      expect(step).toContain(`UNLISTED_TEST_POSTGRES_URL: postgres://postgres@127.0.0.1:${port}/`);
    }
  });

  it('have the right to read the code, and no other, and no secret', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(workflow.match(/permissions:/g)).toHaveLength(1);
    expect(workflow).not.toMatch(/secrets|github\.token|GITHUB_TOKEN|pull_request_target/);
  });

  it('keep no token on disk, and save no cache', () => {
    const using = (action: string): string[] =>
      steps.filter((step) => step.startsWith(`uses: ${action}@`));
    const [checkouts, nodes] = [using('actions/checkout'), using('actions/setup-node')];
    expect(checkouts).toHaveLength(jobs.size - 1);
    expect(nodes).toHaveLength(jobs.size - 1);
    expect(steps.filter((step) => step.includes('uses:'))).toHaveLength(2 * (jobs.size - 1));
    for (const step of checkouts) expect(step).toMatch(/^ {10}persist-credentials: false$/m);
    for (const step of nodes) expect(step).toMatch(/^ {10}package-manager-cache: false$/m);
    expect(workflow).not.toMatch(/^\s*cache:/m);
  });

  it('start only images that are pinned', () => {
    const images = [...workflow.matchAll(/^\s*image: (.*)$/gm)].map(([, image]) => image);
    expect(images).toHaveLength(2);
    for (const image of images) expect(image).toMatch(/^postgres:[\d.]+@sha256:[0-9a-f]{64}$/);
  });

  it('put no value from outside into a script', () => {
    const allowed = [
      '          PART: ${{ matrix.part }}',
      '          PARTS: ${{ strategy.job-total }}',
      '          UNLISTED_UPSTREAM_DIR: ${{ runner.temp }}/upstream',
      '    if: ${{ always() }}',
      '          JOBS: ${{ toJSON(needs) }}',
    ];
    const lines = [...jobs.values()].flatMap((text) => text.split('\n'));
    expect(lines.filter((line) => line.includes('${{'))).toEqual(allowed);
  });
});
