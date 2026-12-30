import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The workflow runs this file with Node alone (.github/workflows/audit.yml). So it may import only what
// comes with Node, and use only TypeScript that Node can leave out.

/** A finding that cannot be fixed yet, or that does not matter here. The audit passes until the date. */
export interface KnownFinding {
  /** The last part of the finding's web address, such as `GHSA-67mh-4wv8-2f99`. */
  readonly advisory: string;
  readonly package: string;
  /** Why the app can live with it, and what has to happen before the note can go. */
  readonly reason: string;
  /** The last day on which the note counts, such as `2027-01-31`. At most 90 days ahead. */
  readonly until: string;
}

/**
 * Only for packages that the app runs with. Those used only in development never make the audit fail.
 * The issue about the finding decides what goes in here (docs/agents/workflow.md).
 */
export const knownFindings: readonly KnownFinding[] = [];

const LONGEST_NOTE_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
const MAY_PASS: ReadonlySet<string> = new Set(['info', 'low', 'moderate']);

interface Finding {
  readonly advisory: string;
  readonly package: string;
  readonly severity: string;
  readonly title: string;
  readonly url: string;
  /** The packages at the top that bring it in: what has to be updated. */
  readonly broughtInBy: readonly string[];
  readonly fix: string;
}

export interface AuditInput {
  /** What `npm audit --json` printed about the packages that the app runs with. */
  readonly runTime: string;
  /** The same about all packages. */
  readonly all: string;
  /** For a pull request: the same as `runTime`, for the branch it goes to. */
  readonly before: string | undefined;
  readonly notes: readonly KnownFinding[];
  readonly today: Date;
}

export function auditDependencies(input: AuditInput): { failed: boolean; summary: string } {
  const { notes, today } = input;
  const runTime = readFindings(input.runTime);
  const all = readFindings(input.all);
  const before = input.before === undefined ? [] : readFindings(input.before);
  if (runTime === undefined || all === undefined || before === undefined) {
    return {
      failed: true,
      summary: summaryOf(true, [
        'npm gave no usable answer, so nobody knows whether the packages are safe. The step before ' +
          'shows what npm said. If npm was not reachable, run this again later.',
      ]),
    };
  }

  const isSame = (a: Finding, b: Finding): boolean =>
    a.advisory === b.advisory && a.package === b.package;
  const noteFor = (finding: Finding): KnownFinding | undefined =>
    notes.find((note) => isAbout(note, finding) && note.until >= dayOf(today));
  const mustGo: Finding[] = [];
  const noted: Finding[] = [];
  const onMain: Finding[] = [];
  const minor: Finding[] = [];
  for (const finding of runTime) {
    if (MAY_PASS.has(finding.severity)) minor.push(finding);
    else if (noteFor(finding) !== undefined) noted.push(finding);
    else if (before.some((other) => isSame(other, finding))) onMain.push(finding);
    else mustGo.push(finding);
  }
  const development = all.filter((finding) => !runTime.some((other) => isSame(other, finding)));
  const notNeeded = notes.filter((note) => !runTime.some((finding) => isAbout(note, finding)));
  const badNotes = problemsWithNotes(notes, today);

  const failed = mustGo.length > 0 || badNotes.length > 0;
  return {
    failed,
    summary: summaryOf(failed, [
      ...badNotes,
      ...section(
        'Has to be dealt with',
        'The app runs with these packages, and the finding is high or critical. ' +
          'What to do is in `docs/agents/workflow.md`, under "When the dependency audit fails".',
        mustGo,
      ),
      ...section(
        'Already on the main branch',
        'High or critical, but this pull request does not add them.',
        onMain,
      ),
      ...section(
        'Known, with a note',
        'High or critical. The audit fails again after the date.',
        noted,
        ['Until', (finding) => noteFor(finding)?.until ?? ''],
        ['Why', (finding) => noteFor(finding)?.reason ?? ''],
      ),
      ...section('Less serious', 'The app runs with these packages.', minor),
      ...section('Only used in development', 'These never make the audit fail.', development),
      ...(notNeeded.length === 0
        ? []
        : [
            'These notes are about nothing that was found, so they can be removed: ' +
              notNeeded.map((note) => plain(`${note.advisory} in ${note.package}`)).join(', '),
          ]),
    ]),
  };
}

/** What is wrong with the notes themselves. A note that has ended is no mistake. */
export function problemsWithNotes(notes: readonly KnownFinding[], today: Date): string[] {
  const latest = dayOf(new Date(today.getTime() + LONGEST_NOTE_DAYS * DAY_MS));
  return notes.flatMap(({ advisory, package: name, reason, until }) => {
    const needs = [
      ...(reason.trim() === '' ? ['a reason'] : []),
      ...(!isDay(until)
        ? ['a real end date']
        : until > latest
          ? [`an end date within ${String(LONGEST_NOTE_DAYS)} days`]
          : []),
    ];
    return needs.map((what) => `The note about ${advisory} in ${name} needs ${what}.`);
  });
}

const isAbout = (note: KnownFinding, finding: Finding): boolean =>
  note.advisory === finding.advisory && note.package === finding.package;

const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

function isDay(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  // JavaScript reads the 30th of February as the 2nd of March.
  return !Number.isNaN(date.getTime()) && dayOf(date) === text;
}

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : 'unknown');

/** Undefined when this is not a report that can be relied on. */
function readFindings(report: string): Finding[] | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(report);
  } catch {
    return undefined;
  }
  if (!isObject(answer) || answer['auditReportVersion'] !== 2) return undefined;
  const { vulnerabilities, metadata } = answer;
  if (!isObject(vulnerabilities) || !isObject(metadata)) return undefined;
  // When npm cannot see the workspaces, it counts only the repository itself, and finds nothing.
  const { dependencies } = metadata;
  if (!isObject(dependencies) || !(Number(dependencies['prod']) > 1)) return undefined;

  const findings = new Map<string, Finding>();
  for (const [name, entry] of Object.entries(vulnerabilities)) {
    if (!isObject(entry) || !Array.isArray(entry['via'])) return undefined;
    for (const via of entry['via'] as unknown[]) {
      // The name of another package in this list, which has the finding itself.
      if (typeof via === 'string') continue;
      if (!isObject(via)) return undefined;
      const url = textOf(via['url']);
      const finding: Finding = {
        advisory: url.slice(url.lastIndexOf('/') + 1),
        package: name,
        severity: textOf(via['severity']),
        title: textOf(via['title']),
        url,
        broughtInBy: topOf(name, vulnerabilities),
        fix: describeFix(entry['fixAvailable']),
      };
      const key = JSON.stringify([finding.advisory, name]);
      const known = findings.get(key);
      // One finding can be there twice, for two ranges of versions. The worse one counts.
      if (known === undefined || MAY_PASS.has(known.severity)) findings.set(key, finding);
    }
  }
  return [...findings.values()];
}

/** Follows who depends on the package, up to those on which nothing else in the report depends. */
function topOf(name: string, vulnerabilities: Fields): string[] {
  const seen = new Set([name]);
  const top: string[] = [];
  // A set can grow while it is read.
  for (const current of seen) {
    const entry = vulnerabilities[current];
    const effects = isObject(entry) ? entry['effects'] : undefined;
    const next = Array.isArray(effects) ? effects.filter((one) => typeof one === 'string') : [];
    if (next.length === 0) top.push(current);
    for (const one of next) seen.add(one);
  }
  return top;
}

function describeFix(fix: unknown): string {
  if (fix === true) return 'yes';
  if (!isObject(fix)) return 'none yet';
  const major = fix['isSemVerMajor'] === true ? ' (a major change)' : '';
  return `${textOf(fix['name'])} ${textOf(fix['version'])}${major}`;
}

type Column = readonly [title: string, value: (finding: Finding) => string];

function section(
  title: string,
  text: string,
  findings: readonly Finding[],
  ...more: readonly Column[]
): string[] {
  if (findings.length === 0) return [];
  const columns: readonly Column[] = [
    ['Package', (finding) => plain(finding.package)],
    ['How serious', (finding) => plain(finding.severity)],
    ['Finding', (finding) => `${linkTo(finding)} ${plain(finding.title)}`],
    ['Brought in by', (finding) => plain(finding.broughtInBy.join(', '))],
    ['Fix', (finding) => plain(finding.fix)],
    ...more.map(([name, value]): Column => [name, (finding) => plain(value(finding))]),
  ];
  const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [
    `### ${title}`,
    text,
    [
      row(columns.map(([name]) => name)),
      row(columns.map(() => '---')),
      ...findings.map((finding) => row(columns.map(([, value]) => value(finding)))),
    ].join('\n'),
  ];
}

const linkTo = ({ advisory, url }: Finding): string =>
  /^https:\/\/github\.com\/advisories\/[\w-]+$/.test(url)
    ? `[${advisory}](${url})`
    : plain(advisory);

/** The names and titles come from outside, so nothing in them may count as Markdown or HTML. */
const plain = (text: string): string =>
  text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|&]/g, '\\$&');

const summaryOf = (failed: boolean, parts: readonly string[]): string =>
  ['## Dependency audit', `**The audit ${failed ? 'failed' : 'passed'}.**`, ...parts].join('\n\n') +
  '\n';

/** Returns the exit code. The paths are those of the reports, in the order of `AuditInput`. */
export function runAudit(
  [runTimePath, allPath, beforePath]: readonly string[],
  options: {
    readonly summaryPath: string | undefined;
    readonly notes: readonly KnownFinding[];
    readonly today: Date;
    readonly print: (text: string) => void;
  },
): number {
  if (runTimePath === undefined || allPath === undefined) {
    throw new Error('Give the paths of the run-time report and of the report about all packages.');
  }
  const { failed, summary } = auditDependencies({
    runTime: read(runTimePath),
    all: read(allPath),
    before: beforePath === undefined ? undefined : read(beforePath),
    notes: options.notes,
    today: options.today,
  });
  options.print(summary);
  if (options.summaryPath !== undefined) appendFileSync(options.summaryPath, summary);
  return failed ? 1 : 0;
}

/** Empty when there is no such file, and that is no usable answer either. */
function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = runAudit(process.argv.slice(2), {
    summaryPath: process.env['GITHUB_STEP_SUMMARY'],
    notes: knownFindings,
    today: new Date(),
    print: (text) => {
      console.log(text);
    },
  });
}
