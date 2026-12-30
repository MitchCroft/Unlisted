import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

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

/**
 * Where `package-lock.json` has what `npm start` of the server runs, although it is there as a package
 * for development: `tsx`, and what comes with it. Another copy that only a tool uses does not count.
 * This goes when `tsx` moves to `dependencies` (#77), because npm then counts it itself.
 */
const RUN_BY_START = /^node_modules\/(tsx|esbuild|@esbuild\/[^/]+|fsevents)$/;
export const alsoInTheApp = (path: string): boolean => RUN_BY_START.test(path);

const LONGEST_NOTE_DAYS = 90;
/** The audit fails again because of the same finding after this many days, and passes in between. */
const REMIND_AFTER_DAYS = 7;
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
  /** Where the weak copies are installed. */
  readonly paths: readonly string[];
}

/** What `npm audit --json` printed. */
export interface Reports {
  /** About the packages that npm installs for the app to run with. */
  readonly runTime: string;
  readonly all: string;
}

export interface AuditInput {
  readonly now: Reports;
  /** For a pull request: the branch it goes to. */
  readonly before: Reports | undefined;
  /**
   * What the run before handed on as `reported`, or anything else. It comes from a cache, so it may be
   * lost, old or made up. All it can do is to put off a failure, by less than a week from its date.
   */
  readonly reported: string;
  readonly notes: readonly KnownFinding[];
  readonly today: Date;
}

export interface AuditResult {
  readonly failed: boolean;
  readonly summary: string;
  /** The day on which the audit last failed because of each serious finding, for the next run. */
  readonly reported: string;
}

export function auditDependencies(input: AuditInput): AuditResult {
  const { notes, today } = input;
  const reportedOn = readReported(input.reported, today);
  const now = readReports(input.now);
  const before = input.before === undefined ? { app: [] } : readReports(input.before);
  if (now === undefined || before === undefined) {
    return {
      failed: true,
      reported: JSON.stringify(Object.fromEntries(reportedOn)),
      summary: summaryOf('The audit failed.', [
        'npm gave no usable answer, so nobody knows whether the packages are safe. The step before ' +
          'shows what npm said. If npm was not reachable, run this again later.',
      ]),
    };
  }

  const reportedLately = (finding: Finding): boolean =>
    (reportedOn.get(keyOf(finding)) ?? '') > dayOf(daysFrom(today, -REMIND_AFTER_DAYS));
  const noteFor = (finding: Finding): KnownFinding | undefined =>
    notes.find((note) => isAbout(note, finding) && note.until >= dayOf(today));
  const mustGo: Finding[] = [];
  const stillOpen: Finding[] = [];
  const noted: Finding[] = [];
  const onMain: Finding[] = [];
  const minor: Finding[] = [];
  for (const finding of now.app) {
    if (MAY_PASS.has(finding.severity)) minor.push(finding);
    else if (noteFor(finding) !== undefined) noted.push(finding);
    else if (before.app.some((other) => keyOf(other) === keyOf(finding))) onMain.push(finding);
    else if (reportedLately(finding)) stillOpen.push(finding);
    else mustGo.push(finding);
  }
  const notNeeded = notes.filter((note) => !now.app.some((finding) => isAbout(note, finding)));
  const badNotes = problemsWithNotes(notes, today);

  const ended = notes.filter((note) =>
    [...mustGo, ...stillOpen, ...onMain].some((finding) => isAbout(note, finding)),
  );

  const failed = mustGo.length > 0 || badNotes.length > 0;
  const open = [...mustGo, ...stillOpen];
  return {
    failed,
    // A run that fails shows all of them, so none of them has to be shown again for a week.
    reported: JSON.stringify(
      Object.fromEntries(
        open.map((finding) => [
          keyOf(finding),
          failed ? dayOf(today) : reportedOn.get(keyOf(finding)),
        ]),
      ),
    ),
    summary: summaryOf(failed ? 'The audit failed.' : passedWith(stillOpen.length), [
      ...badNotes,
      ...section(
        'Has to be dealt with',
        'The app runs with these packages, and the finding is high or critical. ' +
          'What to do is in `docs/agents/workflow.md`, under "When the dependency audit fails".',
        mustGo,
      ),
      ...section(
        'Still open',
        'High or critical, and not dealt with yet. The audit failed because of these less than ' +
          `${String(REMIND_AFTER_DAYS)} days ago, and fails again when that time is over.`,
        stillOpen,
      ),
      ...section(
        'Already on the main branch',
        'High or critical, but the main branch has the same finding in the same package.',
        onMain,
      ),
      ...ended.map(
        (note) =>
          `There was a note about ${plain(`${note.advisory} in ${note.package}`)} until ` +
          `${plain(note.until)}: ${plain(note.reason)}`,
      ),
      ...section(
        'Known, with a note',
        'High or critical. The audit fails again after the date.',
        noted,
        ['Until', (finding) => noteFor(finding)?.until ?? ''],
        ['Why', (finding) => noteFor(finding)?.reason ?? ''],
      ),
      ...section('Less serious', 'The app runs with these packages.', minor),
      ...section('Only used in development', 'These never make the audit fail.', now.development),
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
  const latest = dayOf(daysFrom(today, LONGEST_NOTE_DAYS));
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

const keyOf = (finding: Finding): string => `${finding.advisory} ${finding.package}`;

const passedWith = (open: number): string =>
  open === 0
    ? 'The audit passed.'
    : `The audit passed, but ${String(open)} serious finding${open === 1 ? ' is' : 's are'} still open.`;

const daysFrom = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS);
const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

function isDay(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  // JavaScript reads the 30th of February as the 2nd of March.
  return !Number.isNaN(date.getTime()) && dayOf(date) === text;
}

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === 'string') : [];
const textOf = (value: unknown): string => (typeof value === 'string' ? value : 'unknown');

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Leaves out everything that is not a day up to today. */
function readReported(text: string, today: Date): ReadonlyMap<string, string> {
  const list = parse(text);
  const days = new Map<string, string>();
  for (const [key, day] of isObject(list) ? Object.entries(list) : []) {
    if (typeof day === 'string' && isDay(day) && day <= dayOf(today)) days.set(key, day);
  }
  return days;
}

/** Undefined when these are not reports that can be relied on. */
function readReports(
  reports: Reports,
): { readonly app: Finding[]; readonly development: Finding[] } | undefined {
  const runTime = readFindings(reports.runTime);
  const all = readFindings(reports.all);
  if (runTime === undefined || all === undefined) return undefined;
  const known = new Set(runTime.map(keyOf));
  const others = all.filter((finding) => !known.has(keyOf(finding)));
  const isInTheApp = (finding: Finding): boolean => finding.paths.some(alsoInTheApp);
  return {
    app: [...runTime, ...others.filter(isInTheApp)],
    development: others.filter((finding) => !isInTheApp(finding)),
  };
}

/** Undefined when this is not a report that can be relied on. */
function readFindings(report: string): Finding[] | undefined {
  const answer = parse(report);
  if (!isObject(answer) || answer['auditReportVersion'] !== 2) return undefined;
  const { vulnerabilities, metadata } = answer;
  if (!isObject(vulnerabilities) || !isObject(metadata)) return undefined;
  // When npm cannot see the workspaces, it counts only the repository itself, and finds nothing.
  const { dependencies } = metadata;
  if (!isObject(dependencies) || !(Number(dependencies['prod']) > 1)) return undefined;

  if (!isWhatNpmCounted(vulnerabilities, metadata['vulnerabilities'])) return undefined;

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
        paths: textsIn(entry['nodes']),
      };
      const key = keyOf(finding);
      const known = findings.get(key);
      // One finding can be there twice, for two ranges of versions. The worse one counts.
      if (known === undefined || MAY_PASS.has(known.severity)) findings.set(key, finding);
    }
  }
  const isExplained = Object.entries(vulnerabilities).every(([name, entry]) => {
    const causes = causesOf(name, vulnerabilities);
    const isSerious = isObject(entry) && !MAY_PASS.has(textOf(entry['severity']));
    const own = [...findings.values()].filter((finding) => causes.has(finding.package));
    return own.some((finding) => !isSerious || !MAY_PASS.has(finding.severity));
  });
  return isExplained ? [...findings.values()] : undefined;
}

/** npm counts the packages, by how serious the worst finding in each of them is. */
function isWhatNpmCounted(vulnerabilities: Fields, counts: unknown): boolean {
  if (!isObject(counts) || counts['total'] !== Object.keys(vulnerabilities).length) return false;
  const severities = Object.values(vulnerabilities).map((entry) =>
    isObject(entry) ? entry['severity'] : undefined,
  );
  return Object.entries(counts).every(
    ([name, count]) =>
      name === 'total' || severities.filter((severity) => severity === name).length === count,
  );
}

/** The package, and those named as the reason why it is in the report. */
function causesOf(name: string, vulnerabilities: Fields): ReadonlySet<string> {
  const causes = new Set([name]);
  // A set can grow while it is read.
  for (const current of causes) {
    const entry = vulnerabilities[current];
    for (const via of isObject(entry) ? textsIn(entry['via']) : []) causes.add(via);
  }
  return causes;
}

/** Follows who depends on the package, up to those that we use directly, or on which nothing else depends. */
function topOf(name: string, vulnerabilities: Fields): string[] {
  const seen = new Set([name]);
  const top: string[] = [];
  // A set can grow while it is read.
  for (const current of seen) {
    const entry = vulnerabilities[current];
    const next = isObject(entry) && entry['isDirect'] !== true ? textsIn(entry['effects']) : [];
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

const summaryOf = (result: string, parts: readonly string[]): string =>
  ['## Dependency audit', `**${result}**`, ...parts].join('\n\n') + '\n';

/**
 * Returns the exit code. The arguments are the folder with the two reports, `--before` and the same for
 * the main branch, and `--reported` and the file that is handed on from run to run.
 */
export function runAudit(
  args: readonly string[],
  options: {
    readonly summaryPath: string | undefined;
    readonly notes: readonly KnownFinding[];
    readonly today: Date;
    readonly print: (text: string) => void;
  },
): number {
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { before: { type: 'string' }, reported: { type: 'string' } },
  });
  const [folder] = positionals;
  if (folder === undefined) throw new Error('Give the folder with the reports.');
  const reportsIn = (path: string): Reports => ({
    runTime: read(join(path, 'run-time.json')),
    all: read(join(path, 'all.json')),
  });
  const { failed, summary, reported } = auditDependencies({
    now: reportsIn(folder),
    before: values.before === undefined ? undefined : reportsIn(values.before),
    reported: values.reported === undefined ? '' : read(values.reported),
    notes: options.notes,
    today: options.today,
  });
  options.print(summary);
  if (options.summaryPath !== undefined) appendFileSync(options.summaryPath, summary);
  if (values.reported !== undefined) writeFileSync(values.reported, reported);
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
