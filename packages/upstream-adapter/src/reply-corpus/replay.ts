import type { CorpusEntry, ReplyCorpus } from './corpus.js';

/** What one upstream release made of every text in the corpus, in the corpus's order. */
export interface ClassifierRun {
  readonly upstreamVersion: string;
  /** Plain strings: a new release may answer with a class this app has never heard of. */
  readonly classes: readonly string[];
}

export interface ClassChange {
  readonly entry: CorpusEntry;
  readonly now: string;
}

export interface ReplayReport {
  readonly recordedVersion: string;
  readonly replayedVersion: string;
  readonly checked: number;
  /** Every text whose class changed. Those that would now close a request come first. */
  readonly changes: readonly ClassChange[];
  /** Texts still given another class than a careful reader would give them. */
  readonly misreads: readonly ClassChange[];
}

export function compareReplay(corpus: ReplyCorpus, run: ClassifierRun): ReplayReport {
  return {
    recordedVersion: corpus.upstreamVersion,
    replayedVersion: run.upstreamVersion,
    checked: 0,
    changes: [],
    misreads: [],
  };
}

export function isRecordingWrong(_report: ReplayReport): boolean {
  return false;
}

export function formatReplayReport(_report: ReplayReport): string {
  return '';
}
