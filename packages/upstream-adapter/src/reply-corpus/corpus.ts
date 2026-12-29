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

/** Checks a corpus read from JSON. Throws an error that names the entry and the key at fault. */
export function parseReplyCorpus(value: unknown): ReplyCorpus {
  if (!isRecord(value) || !Array.isArray(value['entries'])) {
    throw new Error('A reply corpus is an object with upstreamVersion and entries');
  }
  const ids = new Set<string>();
  const texts = new Set<string>();
  const entries = value['entries'].map((candidate: unknown) => {
    const entry = parseEntry(candidate);
    addOnce(ids, entry.id, `${entry.id}: id is used twice`);
    addOnce(texts, entry.text, `${entry.id}: text is already in the corpus`);
    return entry;
  });
  return { upstreamVersion: words(value, 'upstreamVersion', 'corpus'), entries };
}

/** One entry to a line, so that a changed class shows up as one changed line. */
export function serialiseReplyCorpus(corpus: ReplyCorpus): string {
  const lines = corpus.entries.map(
    ({ id, source, observedClass, expectedClass, text }) =>
      // JSON.stringify leaves out an expectedClass that is undefined.
      `    ${JSON.stringify({ id, source, observedClass, expectedClass, text })}`,
  );
  return [
    '{',
    `  "upstreamVersion": ${JSON.stringify(corpus.upstreamVersion)},`,
    '  "entries": [',
    lines.join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n');
}

export function isReplyClass(value: unknown): value is ReplyClass {
  return REPLY_CLASSES.some((known) => known === value);
}

const ENTRY_KEYS = new Set(['id', 'source', 'observedClass', 'expectedClass', 'text']);

function parseEntry(value: unknown): CorpusEntry {
  if (!isRecord(value)) {
    throw new Error('Every entry of a reply corpus is an object');
  }
  const id = words(value, 'id', 'entry');
  const unknownKey = Object.keys(value).find((key) => !ENTRY_KEYS.has(key));
  if (unknownKey !== undefined) {
    throw new Error(`${id}: ${unknownKey} is not a key of an entry`);
  }
  const entry = {
    id,
    source: words(value, 'source', id),
    observedClass: replyClass(value, 'observedClass', id),
    text: words(value, 'text', id),
  };
  return 'expectedClass' in value
    ? { ...entry, expectedClass: replyClass(value, 'expectedClass', id) }
    : entry;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function words(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${where}: ${key} must be a text that is not empty`);
  }
  return value;
}

function replyClass(record: Record<string, unknown>, key: string, where: string): ReplyClass {
  const value = record[key];
  if (!isReplyClass(value)) {
    throw new Error(`${where}: ${key} must be one of ${REPLY_CLASSES.join(', ')}`);
  }
  return value;
}

function addOnce(seen: Set<string>, value: string, message: string): void {
  if (seen.has(value)) {
    throw new Error(message);
  }
  seen.add(value);
}
