import { isReplyClass, type CorpusEntry, type ReplyCorpus } from './corpus.js';

/** What one upstream release made of every text in the corpus, in the corpus's order. */
export interface ClassifierRun {
  readonly upstreamVersion: string;
  /** Plain strings: a new release may answer with a class this app has never heard of. */
  readonly classes: readonly string[];
}

/** A text and the class the replayed version gives it. */
export interface Answer {
  readonly entry: CorpusEntry;
  readonly now: string;
}

export interface ReplayReport {
  readonly recordedVersion: string;
  readonly replayedVersion: string;
  readonly checked: number;
  /** Every text whose class changed. Those that would now close a request come first. */
  readonly changes: readonly Answer[];
  /** Texts still given another class than a careful reader would give them. */
  readonly misreads: readonly Answer[];
  /** How many texts say what a careful reader would answer. */
  readonly judged: number;
}

/** Upstream closes a request on these answers and stops chasing it, so a wrong one does the most harm. */
const CLOSING_CLASSES: readonly string[] = ['done', 'no_record'];

export function compareReplay(corpus: ReplyCorpus, run: ClassifierRun): ReplayReport {
  const { entries } = corpus;
  if (run.classes.length !== entries.length) {
    throw new Error(
      `Upstream gave ${String(run.classes.length)} classes for ${String(entries.length)} texts`,
    );
  }
  const answers = run.classes.flatMap((now, index) => {
    const entry = entries[index];
    return entry === undefined ? [] : [{ entry, now }];
  });
  const changes = answers.filter(({ entry, now }) => now !== entry.observedClass);
  return {
    recordedVersion: corpus.upstreamVersion,
    replayedVersion: run.upstreamVersion,
    checked: entries.length,
    changes: [
      ...changes.filter((change) => nowCloses(change)),
      ...changes.filter((change) => !nowCloses(change)),
    ],
    misreads: answers.filter(
      ({ entry, now }) => entry.expectedClass !== undefined && now !== entry.expectedClass,
    ),
    judged: entries.filter((entry) => entry.expectedClass !== undefined).length,
  };
}

/**
 * True when the very version the corpus was recorded with answers differently. That is a mistake in
 * the corpus and must fail; a change on any other version is upstream's doing and is for review.
 */
export function isRecordingWrong(report: ReplayReport): boolean {
  return report.recordedVersion === report.replayedVersion && report.changes.length > 0;
}

/** The report as Markdown, for a terminal, a pull request or a CI job summary. */
export function formatReplayReport(report: ReplayReport): string {
  return [
    '## Reply corpus replay',
    `Recorded with upstream \`${report.recordedVersion}\`, replayed with \`${report.replayedVersion}\`.`,
    ...describeChanges(report),
    ...describeMisreads(report),
    '',
  ].join('\n\n');
}

function describeChanges({ changes, checked }: ReplayReport): string[] {
  if (changes.length === 0) {
    return [`No class changed in ${String(checked)} texts.`];
  }
  const closing = changes.filter(nowCloses).map(({ entry }) => entry.id);
  const unknown = new Set(changes.map(({ now }) => now).filter((now) => !isReplyClass(now)));
  return [
    `${String(changes.length)} of ${String(checked)} texts changed class.`,
    ...(closing.length === 0
      ? []
      : [
          `${String(closing.length)} ${closing.length === 1 ? 'text is' : 'texts are'} now read as an answer that closes the request: ${closing.join(', ')}.`,
        ]),
    ...(unknown.size === 0
      ? []
      : [`Classes this app does not know: ${[...unknown].map(code).join(', ')}.`]),
    [
      '| Entry | Was | Now | Should be | Text |',
      '| --- | --- | --- | --- | --- |',
      ...changes.map(
        ({ entry, now }) =>
          `| ${entry.id} | ${code(entry.observedClass)} | ${code(now)} | ${entry.expectedClass === undefined ? 'not judged' : code(entry.expectedClass)} | ${cell(entry.text)} |`,
      ),
    ].join('\n'),
  ];
}

function describeMisreads({ misreads, judged }: ReplayReport): string[] {
  if (misreads.length === 0) {
    return [];
  }
  const list = misreads.map(
    ({ entry, now }) => `${entry.id} (${code(now)}, should be ${code(entry.expectedClass ?? '')})`,
  );
  return [
    `${String(misreads.length)} of ${String(judged)} judged ${judged === 1 ? 'text' : 'texts'} ${misreads.length === 1 ? 'is' : 'are'} misread: ${list.join(', ')}.`,
  ];
}

function nowCloses({ entry, now }: Answer): boolean {
  return CLOSING_CLASSES.includes(now) && !CLOSING_CLASSES.includes(entry.observedClass);
}

function code(value: string): string {
  return `\`${value}\``;
}

function cell(text: string): string {
  return text.replaceAll(/\s+/g, ' ').replaceAll('|', '\\|');
}
