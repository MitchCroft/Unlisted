import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alsoInTheApp,
  auditDependencies,
  knownFindings,
  problemsWithNotes,
  runAudit,
  type KnownFinding,
  type Reports,
} from './dependency-audit.js';

const TODAY = new Date('2026-12-30T17:41:00Z');

interface Weakness {
  readonly name: string;
  readonly id?: string;
  readonly severity?: string | null;
  readonly title?: string;
  readonly effects?: readonly string[];
  readonly fix?: unknown;
  readonly isDirect?: boolean;
  readonly nodes?: readonly string[];
}

const urlOf = (id: string): string => `https://github.com/advisories/${id}`;

/** What `npm audit --json` prints, as npm 10 does. */
function reportOf(weaknesses: readonly Weakness[], packages = 94): string {
  const entries = new Map<string, { via: object[]; [field: string]: unknown }>();
  for (const [index, weakness] of weaknesses.entries()) {
    const { name, id = `GHSA-${name}`, severity = 'high', title = 'Something bad' } = weakness;
    const via = { source: index, name, dependency: name, title, url: urlOf(id), severity };
    const entry = entries.get(name);
    if (entry !== undefined) entry.via.push(via);
    else {
      const { effects = [], fix = false, isDirect = false } = weakness;
      const { nodes = [`node_modules/${name}`] } = weakness;
      const more = { effects, isDirect, nodes, fixAvailable: fix };
      entries.set(name, { name, severity, ...more, via: [via] });
    }
  }
  return reportWith(Object.fromEntries(entries), packages);
}

/** With npm's own count of the packages, by how serious the worst finding in each is. */
function reportWith(vulnerabilities: Record<string, object>, packages = 94): string {
  const counts: Record<string, number> = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
  for (const { severity } of Object.values(vulnerabilities) as { severity?: string }[]) {
    if (severity !== undefined && severity in counts)
      counts[severity] = (counts[severity] ?? 0) + 1;
  }
  return JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities,
    metadata: {
      vulnerabilities: { ...counts, total: Object.keys(vulnerabilities).length },
      dependencies: { prod: packages, dev: 305, total: packages + 305 },
    },
  });
}

const reportsOf = (
  runTime: readonly Weakness[],
  development: readonly Weakness[] = [],
): Reports => ({ runTime: reportOf(runTime), all: reportOf([...runTime, ...development]) });

const note = (more: Partial<KnownFinding> = {}): KnownFinding => ({
  advisory: 'GHSA-lodash',
  package: 'lodash',
  reason: 'No fix yet, and the app never calls the weak function.',
  until: '2027-01-31',
  ...more,
});

const audit = (
  runTime: readonly Weakness[],
  more: {
    readonly development?: readonly Weakness[];
    readonly before?: Reports;
    readonly notes?: readonly KnownFinding[];
    readonly reported?: string;
  } = {},
): ReturnType<typeof auditDependencies> =>
  auditDependencies({
    now: reportsOf(runTime, more.development),
    before: more.before,
    reported: more.reported ?? '',
    notes: more.notes ?? [],
    today: TODAY,
  });

describe('[dependency-audit] packages that the app runs with', () => {
  it.each(['high', 'critical'])(
    'fails on a finding that is %s, and says what it is',
    (severity) => {
      const { failed, summary } = audit([
        { name: 'lodash', severity, title: 'Runs any command', effects: [], fix: true },
      ]);
      expect(failed).toBe(true);
      expect(summary).toContain('**The audit failed.**');
      expect(summary).toContain(
        `| lodash | ${severity} | [GHSA-lodash](${urlOf('GHSA-lodash')}) Runs any command | lodash | yes |`,
      );
    },
  );

  it.each(['info', 'low', 'moderate'])('lists a finding that is %s, and passes', (severity) => {
    const { failed, summary } = audit([{ name: 'lodash', severity }]);
    expect(failed).toBe(false);
    expect(summary).toContain(`| lodash | ${severity} |`);
  });

  it.each(['disastrous', null])('fails on a severity that it does not know: %s', (severity) => {
    expect(audit([{ name: 'lodash', severity }]).failed).toBe(true);
  });

  it('fails when only one of several findings in a package is high', () => {
    const { failed, summary } = audit([
      { name: 'lodash', id: 'GHSA-1', severity: 'low' },
      { name: 'lodash', id: 'GHSA-2', severity: 'high' },
    ]);
    expect(failed).toBe(true);
    expect(summary).toContain('GHSA-1');
    expect(summary).toContain('GHSA-2');
  });

  it('names the packages that bring in the weak one, and the version that fixes it', () => {
    const { summary } = auditDependencies({
      now: {
        runTime: reportWith({
          qs: {
            severity: 'high',
            effects: ['body-parser', 'express'],
            fixAvailable: { name: 'express', version: '5.0.0', isSemVerMajor: true },
            via: [{ name: 'qs', title: 'Too slow', url: urlOf('GHSA-qs'), severity: 'high' }],
          },
          // Packages can depend on each other in a circle.
          'body-parser': { severity: 'high', effects: ['express', 'qs'], via: ['qs'] },
          express: { severity: 'high', effects: [], via: ['qs', 'body-parser'] },
        }),
        all: reportOf([]),
      },
      before: undefined,
      reported: '',
      notes: [],
      today: TODAY,
    });
    expect(summary).toContain('Too slow | express | express 5.0.0 (a major change) |');
    expect(summary.match(/Too slow/g)).toHaveLength(1);
  });

  it('names a package that we use directly, and not what else depends on it', () => {
    const { summary } = audit([{ name: 'pg', isDirect: true, effects: ['drizzle-orm'] }]);
    expect(summary).toContain('| pg | none yet |');
  });

  it('counts what `npm start` runs as part of the app, although npm does not', () => {
    const tsx = { name: 'tsx', severity: 'critical' };
    const { failed, summary } = audit([], { development: [tsx] });
    expect(failed).toBe(true);
    expect(summary).toMatch(/### Has to be dealt with[^#]*\| tsx \| critical/);
    expect(summary).not.toContain('Only used in development');
  });

  it('leaves another copy of such a package, which only a tool uses, with the tools', () => {
    const nodes = ['node_modules/drizzle-kit/node_modules/esbuild'];
    const copy = { name: 'esbuild', severity: 'critical', nodes };
    expect(audit([], { development: [copy] }).failed).toBe(false);
  });

  it('knows everything that `npm start` runs, and nothing that npm counts itself', () => {
    const { packages } = JSON.parse(
      readFileSync(new URL('../../../../package-lock.json', import.meta.url), 'utf8'),
    ) as {
      packages: Record<
        string,
        {
          dev?: boolean;
          dependencies?: Record<string, string>;
          optionalDependencies?: Record<string, string>;
        }
      >;
    };
    const needed = new Set(['node_modules/tsx']);
    // A set can grow while it is read.
    for (const path of needed) {
      const { dependencies = {}, optionalDependencies = {} } = packages[path] ?? {};
      for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
        needed.add(`node_modules/${name}`);
      }
    }
    // When tsx moves to `dependencies`, npm counts it itself, and the list has to go.
    expect([...needed].filter((path) => packages[path]?.dev !== true)).toEqual([]);
    expect([...needed].filter((path) => !alsoInTheApp(path))).toEqual([]);
    const other = Object.keys(packages).filter((path) => alsoInTheApp(path) && !needed.has(path));
    expect(other).toEqual([]);
  });

  it('passes with nothing to say when nothing was found', () => {
    const { failed, summary } = audit([]);
    expect(failed).toBe(false);
    expect(summary).toContain('**The audit passed.**');
    expect(summary).not.toContain('|');
  });
});

describe('[dependency-audit] packages that are used only in development', () => {
  it('lists them apart, and never fails because of them', () => {
    const { failed, summary } = audit([], {
      development: [
        { name: 'vitest', severity: 'critical' },
        { name: 'postcss', severity: 'moderate', effects: ['vite'] },
      ],
    });
    expect(failed).toBe(false);
    expect(summary).toMatch(/### Only used in development[^#]*\| vitest \| critical/);
    expect(summary).toMatch(/### Only used in development[^#]*\| postcss \| moderate/);
  });

  it('does not list a finding twice', () => {
    expect(audit([{ name: 'lodash' }]).summary).not.toContain('Only used in development');
  });
});

describe('[dependency-audit] notes about known findings', () => {
  it('passes with a note, and shows the reason and the end date', () => {
    const { failed, summary } = audit([{ name: 'lodash' }], { notes: [note()] });
    expect(failed).toBe(false);
    expect(summary).toContain('No fix yet, and the app never calls the weak function.');
    expect(summary).toContain('2027-01-31');
  });

  it('says that there was a note when it has ended', () => {
    const { summary } = audit([{ name: 'lodash' }], { notes: [note({ until: '2026-12-29' })] });
    expect(summary).toContain('until 2026-12-29');
    expect(summary).toContain('No fix yet, and the app never calls the weak function.');
  });

  it.each([
    ['of another finding', note({ advisory: 'GHSA-other' })],
    ['of another package', note({ package: 'lodash-es' })],
    ['that ended yesterday', note({ until: '2026-12-29' })],
  ])('fails with a note %s', (_what, other) => {
    expect(audit([{ name: 'lodash' }], { notes: [other] }).failed).toBe(true);
  });

  it('counts the last day of a note', () => {
    expect(audit([{ name: 'lodash' }], { notes: [note({ until: '2026-12-30' })] }).failed).toBe(
      false,
    );
  });

  it('says which notes can be removed, and does not fail because of them', () => {
    const { failed, summary } = audit([], { notes: [note()] });
    expect(failed).toBe(false);
    expect(summary).toMatch(/can be removed[^]*GHSA-lodash/);
  });

  it.each([
    ['a reason', note({ reason: ' ' })],
    ['a real end date', note({ until: '2027-02-30' })],
    ['a real end date', note({ until: 'soon' })],
    ['an end date within 90 days', note({ until: '2027-03-31' })],
  ])('refuses a note without %s', (what, bad) => {
    expect(problemsWithNotes([bad], TODAY)).toEqual([
      `The note about GHSA-lodash in lodash needs ${what}.`,
    ]);
    const { failed, summary } = audit([{ name: 'lodash' }], { notes: [bad] });
    expect(failed).toBe(true);
    expect(summary).toContain(what);
  });

  it('allows a note for 90 days', () => {
    expect(problemsWithNotes([note({ until: '2027-03-30' })], TODAY)).toEqual([]);
  });

  it('has only notes with a reason and an end date in this repository', () => {
    expect(problemsWithNotes(knownFindings, new Date())).toEqual([]);
  });
});

describe('[dependency-audit] a pull request', () => {
  it('does not fail because of what main has already, and says so', () => {
    const { failed, summary } = audit([{ name: 'lodash' }], {
      before: reportsOf([{ name: 'lodash' }]),
    });
    expect(failed).toBe(false);
    expect(summary).toMatch(/### Already on the main branch[^#]*\| lodash \| high/);
  });

  it('fails because of what it adds', () => {
    const { failed, summary } = audit([{ name: 'lodash' }, { name: 'qs' }], {
      before: reportsOf([{ name: 'lodash' }]),
    });
    expect(failed).toBe(true);
    expect(summary).toMatch(/### Has to be dealt with[^#]*\| qs \| high/);
  });

  it('fails because of another finding in a package that has one already', () => {
    const [old, added] = [
      { name: 'lodash', id: 'GHSA-old' },
      { name: 'lodash', id: 'GHSA-added' },
    ];
    const { failed, summary } = audit([old, added], { before: reportsOf([old]) });
    expect(failed).toBe(true);
    expect(summary).toMatch(/### Has to be dealt with[^#]*GHSA-added[^#]*### Already/);
  });

  it('fails when the app begins to use a weak package that was only used in development', () => {
    const { failed } = audit([{ name: 'lodash' }], {
      before: reportsOf([], [{ name: 'lodash' }]),
    });
    expect(failed).toBe(true);
  });
});

describe('[dependency-audit] a finding that is open for longer', () => {
  const [lodash, qs] = [{ name: 'lodash' }, { name: 'qs' }];
  const listOf = (dates: Record<string, unknown>): string => JSON.stringify(dates);

  it('fails on the first day, and hands on the date for the days after it', () => {
    const { failed, reported } = audit([lodash]);
    expect(failed).toBe(true);
    expect(JSON.parse(reported)).toEqual({ 'GHSA-lodash lodash': '2026-12-30' });
  });

  it.each(['2026-12-30', '2026-12-29', '2026-12-24'])(
    'passes when the audit failed because of it on %s, and shows it first',
    (day) => {
      const list = listOf({ 'GHSA-lodash lodash': day });
      const { failed, summary, reported } = audit([lodash, { name: 'ws', severity: 'low' }], {
        reported: list,
      });
      expect(failed).toBe(false);
      expect(summary).toMatch(/passed, but[^#]*open\.\*\*\n\n### Still open[^#]*\| lodash \| high/);
      expect(JSON.parse(reported)).toEqual(JSON.parse(list));
    },
  );

  it('fails again after a week, and then starts a new one', () => {
    const { failed, reported } = audit([lodash], {
      reported: listOf({ 'GHSA-lodash lodash': '2026-12-23' }),
    });
    expect(failed).toBe(true);
    expect(JSON.parse(reported)).toEqual({ 'GHSA-lodash lodash': '2026-12-30' });
  });

  it('fails because of a new one, and does not fail for the other one a few days later', () => {
    const { failed, summary, reported } = audit([lodash, qs], {
      reported: listOf({ 'GHSA-lodash lodash': '2026-12-25' }),
    });
    expect(failed).toBe(true);
    expect(summary).toMatch(/### Has to be dealt with[^#]*\| qs[^#]*### Still open[^#]*\| lodash/);
    expect(JSON.parse(reported)).toEqual({
      'GHSA-lodash lodash': '2026-12-30',
      'GHSA-qs qs': '2026-12-30',
    });
  });

  it('forgets one that is gone, or that has a note, so that it counts as new when it comes back', () => {
    const list = listOf({ 'GHSA-lodash lodash': '2026-12-29', 'GHSA-qs qs': '2026-12-29' });
    const { reported } = audit([lodash], { reported: list, notes: [note()] });
    expect(JSON.parse(reported)).toEqual({});
  });

  it.each([
    ['nothing', ''],
    ['no JSON', 'x'],
    ['a list', '["GHSA-lodash lodash"]'],
    ['null', 'null'],
    ['a day to come', listOf({ 'GHSA-lodash lodash': '2026-12-31' })],
    ['no date', listOf({ 'GHSA-lodash lodash': 'zzzz' })],
    ['a date with more behind it', listOf({ 'GHSA-lodash lodash': '2026-12-29x' })],
    ['a number', listOf({ 'GHSA-lodash lodash': 20261230 })],
    ['another finding', listOf({ 'GHSA-other lodash': '2026-12-30' })],
    ['another package', listOf({ 'GHSA-lodash qs': '2026-12-30' })],
  ])('counts it as new when the list holds %s', (_what, reported) => {
    const answer = audit([lodash], { reported });
    expect(answer.failed).toBe(true);
    expect(JSON.parse(answer.reported)).toEqual({ 'GHSA-lodash lodash': '2026-12-30' });
  });

  it('keeps the list when npm gives no usable answer', () => {
    const list = { 'GHSA-lodash lodash': '2026-12-29' };
    const { failed, reported } = auditDependencies({
      now: { runTime: '', all: '' },
      before: undefined,
      reported: listOf({ ...list, 'GHSA-qs qs': 'x' }),
      notes: [],
      today: TODAY,
    });
    expect(failed).toBe(true);
    expect(JSON.parse(reported)).toEqual(list);
  });
});

describe('[dependency-audit] an answer that is of no use', () => {
  const advisory = (severity: string): object => ({
    name: 'qs',
    title: 'Bad',
    url: urlOf('GHSA-qs'),
    severity,
  });

  it.each([
    ['nothing', ''],
    ['no JSON', 'npm error'],
    ['an error', JSON.stringify({ message: 'secret-host refused', error: { summary: '' } })],
    ['a list', '[]'],
    ['null', 'null'],
    ['another version', JSON.stringify({ auditReportVersion: 3, vulnerabilities: {} })],
    // npm says this when it cannot see the folders of the workspaces, and then it finds nothing.
    ['no packages', reportOf([], 1)],
    ['an unreadable finding', reportWith({ lodash: { severity: 'low', via: [7] } })],
    ['a finding with no cause', reportWith({ express: { severity: 'critical', via: [] } })],
    ['a cause that is missing', reportWith({ express: { severity: 'critical', via: ['qs'] } })],
    [
      'a cause that is less serious',
      reportWith({
        express: { severity: 'critical', via: ['qs'] },
        qs: { severity: 'low', via: [advisory('low')] },
      }),
    ],
    [
      'a cause that leads nowhere',
      reportWith({
        express: { severity: 'low', via: ['qs'] },
        qs: { severity: 'low', via: ['express'] },
      }),
    ],
    ['fewer than it counted', reportOf([]).replace('"critical":0', '"critical":3')],
    ['fewer in total than it counted', reportOf([]).replace('"total":0', '"total":1')],
    ['no count', reportOf([]).replace('"total":0', '"other":0')],
  ])('fails when npm says %s, and does not call that safe', (_what, answer) => {
    const good = reportsOf([]);
    for (const reports of [
      { now: { ...good, runTime: answer }, before: undefined },
      { now: { ...good, all: answer }, before: undefined },
      { now: good, before: { ...good, runTime: answer } },
      { now: good, before: { ...good, all: answer } },
    ]) {
      const { failed, summary } = auditDependencies({
        ...reports,
        reported: '',
        notes: [],
        today: TODAY,
      });
      expect(failed).toBe(true);
      expect(summary).toContain('npm gave no usable answer');
      expect(summary).not.toContain('passed');
      expect(summary).not.toContain('secret-host');
    }
  });
});

describe('[dependency-audit] the summary', () => {
  it('shows text from outside as text, whatever it holds', () => {
    const { summary } = audit([
      {
        name: 'lodash',
        id: 'x](https://evil.example.org)',
        title: 'a | b\n::error::c <img src=x> [d](https://evil.example.org) `e`',
      },
    ]);
    expect(summary).toContain('\\<img');
    expect(summary).not.toMatch(/(?<!\\)\]\(https:\/\/evil/);
    expect(summary).not.toMatch(/^::/m);
    const [row = ''] = summary.split('\n').filter((line) => line.startsWith('| lodash'));
    expect(row.match(/(?<!\\)\|/g)).toHaveLength(6);
  });
});

describe('[dependency-audit] the command', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'unlisted-audit-'));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true });
  });

  /** A folder with the two reports, as the workflow leaves it. */
  const folderWith = (name: string, weaknesses: readonly Weakness[]): string => {
    const path = join(folder, name);
    mkdirSync(path, { recursive: true });
    const { runTime, all } = reportsOf(weaknesses);
    writeFileSync(join(path, 'run-time.json'), runTime);
    writeFileSync(join(path, 'all.json'), all);
    return path;
  };

  it('reads the reports, adds to the job summary, and says how it ended', () => {
    const summaryPath = join(folder, 'summary.md');
    writeFileSync(summaryPath, 'before\n');
    const printed: string[] = [];
    const run = (now: readonly Weakness[], ...more: string[]): number =>
      runAudit([folderWith('now', now), ...more], {
        summaryPath,
        today: TODAY,
        notes: [],
        print: (text) => printed.push(text),
      });
    const lodash = [{ name: 'lodash' }];
    expect(run([])).toBe(0);
    expect(run(lodash)).toBe(1);
    expect(run(lodash, '--before', folderWith('main', lodash))).toBe(0);
    expect(run([], '--before', join(folder, 'missing'))).toBe(1);
    const summary = readFileSync(summaryPath, 'utf8');
    expect(summary).toMatch(/^before\n/);
    expect(summary).toContain('lodash');
    expect(printed.join('')).toContain('lodash');

    const list = join(folder, 'reported.json');
    expect(run(lodash, '--reported', list)).toBe(1);
    expect(run(lodash, '--reported', list)).toBe(0);
    expect(run([], '--reported', list)).toBe(0);
    expect(run(lodash, '--reported', list)).toBe(1);
  });

  it('needs the reports', () => {
    const options = { summaryPath: undefined, today: TODAY, notes: [], print: () => undefined };
    expect(() => runAudit([], options)).toThrow('folder');
  });

  it.each([
    [0, []],
    [1, [{ name: 'lodash' }]],
  ])('ends with the exit code %d when it is started as a program', async (code, weaknesses) => {
    const { argv, exitCode } = process;
    const path = fileURLToPath(new URL('./dependency-audit.ts', import.meta.url));
    const print = vi.spyOn(console, 'log').mockReturnValue();
    vi.stubEnv('GITHUB_STEP_SUMMARY', join(folder, 'summary.md'));
    vi.resetModules();
    try {
      process.argv = ['node', path, folderWith('now', weaknesses)];
      await import('./dependency-audit.js');
      expect(process.exitCode).toBe(code);
      expect(print).toHaveBeenCalledOnce();
      expect(readFileSync(join(folder, 'summary.md'), 'utf8')).toContain('The audit');
    } finally {
      Object.assign(process, { argv, exitCode });
      vi.unstubAllEnvs();
      print.mockRestore();
    }
  });

  /** So the workflow installs nothing, and runs no code of the packages that it checks. */
  it('runs with Node alone', () => {
    const source = readFileSync(new URL('./dependency-audit.ts', import.meta.url), 'utf8');
    const plain = stripTypeScriptTypes(source);
    const imported = [...plain.matchAll(/\bfrom '([^']+)'/g)].map(([, name]) => name);
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.filter((name) => name?.startsWith('node:') !== true)).toEqual([]);
  });
});

describe('[dependency-audit] the workflow', () => {
  const workflow = readFileSync(
    new URL('../../../../.github/workflows/audit.yml', import.meta.url),
    'utf8',
  );

  it('has the right to read the code, and no other, and no secret', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(workflow.match(/permissions:/g)).toHaveLength(1);
    expect(workflow).not.toMatch(/secrets|github\.token|write/i);
    expect(workflow).toContain('persist-credentials: false');
  });

  it("uses only GitHub's own actions, in the versions of the other workflows", () => {
    const actions = (text: string): string[] =>
      [...text.matchAll(/uses: (\S+)/g)].map(([, action]) => action ?? '');
    const ci = readFileSync(
      new URL('../../../../.github/workflows/ci.yml', import.meta.url),
      'utf8',
    );
    const own = ['actions/checkout@v7', 'actions/setup-node@v7'];
    expect(actions(workflow)).toEqual([
      ...own,
      'actions/cache/restore@v6',
      'actions/cache/save@v6',
    ]);
    expect(actions(ci)).toEqual(expect.arrayContaining(own));
  });

  it('reads and saves the list of reported findings only for the main branch', () => {
    const steps = workflow.split(/^ {6}- /m).filter((step) => step.includes('actions/cache/'));
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(step).toMatch(/if: .*github\.ref == 'refs\/heads\/main'/);
      expect(step).toContain(
        'key: dependency-audit-${{ github.run_id }}-${{ github.run_attempt }}',
      );
    }
    // Also after the audit has failed. Otherwise it would fail again on the next day.
    expect(steps[1]).toContain('!cancelled()');
    expect(workflow).toMatch(/GITHUB_REF" = refs\/heads\/main \]; then .*--reported/);
  });

  it('asks every day, and hides no failure', () => {
    expect(workflow).toMatch(/cron: '\d+ \d+ \* \* \*'/);
    expect(workflow).not.toContain('continue-on-error');
    expect(workflow.slice(workflow.indexOf('name: Report'))).not.toContain('||');
  });

  it('installs no package', () => {
    expect(workflow).not.toMatch(/npm (ci|install|i|run|exec)\b|npx/);
  });
});
