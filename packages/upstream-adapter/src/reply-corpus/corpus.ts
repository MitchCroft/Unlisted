import { readFileSync } from 'node:fs';

/** What upstream's `replies.classify` can answer in the version the corpus was recorded with. */
export const REPLY_CLASSES = [
  'bounced',
  'click_link',
  'done',
  'moved',
  'no_record',
  'received',
  'refused',
  'suppressed',
  'unclear',
  'use_form',
  'wants_details',
  'wants_id',
] as const;

export type ReplyClass = (typeof REPLY_CLASSES)[number];

export interface CorpusEntry {
  readonly id: string;
  /** Where the text comes from. */
  readonly source: string;
  /** The class upstream gave this text, right or wrong. */
  readonly observedClass: ReplyClass;
  /** The class a careful reader would give it, where someone has judged that. */
  readonly expectedClass?: ReplyClass;
  readonly text: string;
}

export interface ReplyCorpus {
  /** The upstream release that gave every `observedClass`. */
  readonly upstreamVersion: string;
  readonly entries: readonly CorpusEntry[];
}

export const CORPUS_FILE = new URL(
  '../../../../fixtures/reply-corpus/corpus.json',
  import.meta.url,
);

export function loadReplyCorpus(): ReplyCorpus {
  return parseReplyCorpus(JSON.parse(readFileSync(CORPUS_FILE, 'utf8')));
}

export function parseReplyCorpus(_value: unknown): ReplyCorpus {
  return { upstreamVersion: '', entries: [] };
}

export function serialiseReplyCorpus(_corpus: ReplyCorpus): string {
  return '';
}
