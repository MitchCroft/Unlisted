import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  auditDependencies,
  knownFindings,
  problemsWithNotes,
  runAudit,
  type KnownFinding,
} from './dependency-audit.js';

const TODAY = new Date('2026-12-30T17:41:00Z');

interface Weakness {
  readonly name: string;
  readonly id?: string;
  readonly severity?: string | null;
  readonly title?: string;
  readonly effects?: readonly string[];
  readonly fix?: unknown;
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
      const { effects = [], fix = false } = weakness;
      entries.set(name, { name, severity, effects, fixAvailable: fix, via: [via] });
    }
  }
  return JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: Object.fromEntries(entries),
    metadata: { dependencies: { prod: packages, dev: 305, total: packages + 305 } },
  });
}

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
    readonly before?: readonly Weakness[];
    readonly notes?: readonly KnownFinding[];
  } = {},
): { failed: boolean; summary: string } =>
  auditDependencies({
    runTime: reportOf(runTime),
    all: reportOf([...runTime, ...(more.development ?? [])]),
    before: more.before === undefined ? undefined : reportOf(more.before),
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
      runTime: JSON.stringify({
        auditReportVersion: 2,
        vulnerabilities: {
          qs: {
            effects: ['body-parser', 'express'],
            fixAvailable: { name: 'express', version: '5.0.0', isSemVerMajor: true },
            via: [{ name: 'qs', title: 'Too slow', url: urlOf('GHSA-qs'), severity: 'high' }],
          },
          // Packages can depend on each other in a circle.
          'body-parser': { effects: ['express', 'qs'], fixAvailable: true, via: ['qs'] },
          express: { effects: [], fixAvailable: true, via: ['qs', 'body-parser'] },
        },
        metadata: { dependencies: { prod: 94, total: 399 } },
      }),
      all: reportOf([]),
      before: undefined,
      notes: [],
      today: TODAY,
    });
    expect(summary).toContain('Too slow | express | express 5.0.0 (a major change) |');
    expect(summary.match(/Too slow/g)).toHaveLength(1);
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
        { name: 'esbuild', severity: 'moderate', effects: ['drizzle-kit'] },
      ],
    });
    expect(failed).toBe(false);
    expect(summary).toMatch(/### Only used in development[^#]*\| vitest \| critical/);
    expect(summary).toMatch(/### Only used in development[^#]*\| esbuild \| moderate/);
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
    const { failed, summary } = audit([{ name: 'lodash' }], { before: [{ name: 'lodash' }] });
    expect(failed).toBe(false);
    expect(summary).toMatch(/### Already on the main branch[^#]*\| lodash \| high/);
  });

  it('fails because of what it adds', () => {
    const { failed, summary } = audit([{ name: 'lodash' }, { name: 'qs' }], {
      before: [{ name: 'lodash' }],
    });
    expect(failed).toBe(true);
    expect(summary).toMatch(/### Has to be dealt with[^#]*\| qs \| high/);
  });
});

describe('[dependency-audit] an answer that is of no use', () => {
  it.each([
    ['nothing', ''],
    ['no JSON', 'npm error'],
    ['an error', JSON.stringify({ message: 'secret-host refused', error: { summary: '' } })],
    ['a list', '[]'],
    ['null', 'null'],
    ['another version', JSON.stringify({ auditReportVersion: 3, vulnerabilities: {} })],
    // npm says this when it cannot see the folders of the workspaces, and then it finds nothing.
    ['no packages', reportOf([], 1)],
    ['an unreadable finding', reportOf([]).replace('{}', '{"lodash":{"via":[7]}}')],
  ])('fails when npm says %s, and does not call that safe', (_what, answer) => {
    for (const place of ['runTime', 'all', 'before'] as const) {
      const reports = { runTime: reportOf([]), all: reportOf([]), before: reportOf([]) };
      const { failed, summary } = auditDependencies({
        ...reports,
        [place]: answer,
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

  const file = (name: string, text: string): string => {
    const path = join(folder, name);
    writeFileSync(path, text);
    return path;
  };

  it('reads the reports, adds to the job summary, and says how it ended', () => {
    const summaryPath = file('summary.md', 'before\n');
    const printed: string[] = [];
    const run = (weaknesses: readonly Weakness[], ...before: string[]): number =>
      runAudit(
        [file('run-time.json', reportOf(weaknesses)), file('all.json', reportOf([])), ...before],
        { summaryPath, today: TODAY, notes: [], print: (text) => printed.push(text) },
      );
    expect(run([])).toBe(0);
    expect(run([{ name: 'lodash' }])).toBe(1);
    expect(run([{ name: 'lodash' }], file('before.json', reportOf([{ name: 'lodash' }])))).toBe(0);
    expect(run([], join(folder, 'missing.json'))).toBe(1);
    const summary = readFileSync(summaryPath, 'utf8');
    expect(summary).toMatch(/^before\n/);
    expect(summary).toContain('lodash');
    expect(printed.join('')).toContain('lodash');
  });

  it('needs the two reports', () => {
    const options = { summaryPath: undefined, today: TODAY, notes: [], print: () => undefined };
    expect(() => runAudit([], options)).toThrow('run-time');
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
    expect(actions(workflow)).toEqual(['actions/checkout@v7', 'actions/setup-node@v7']);
    expect(actions(ci)).toEqual(expect.arrayContaining(actions(workflow)));
  });

  it('installs no package', () => {
    expect(workflow).not.toMatch(/npm (ci|install|i|run|exec)\b|npx/);
  });
});
