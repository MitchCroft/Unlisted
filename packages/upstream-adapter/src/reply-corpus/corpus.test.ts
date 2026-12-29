import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CORPUS_FILE,
  loadReplyCorpus,
  parseReplyCorpus,
  REPLY_CLASSES,
  serialiseReplyCorpus,
} from './corpus.js';

const entry = { id: 'a-1', source: 'made up', observedClass: 'done', text: 'Erased.' };

function corpusOf(...entries: unknown[]): unknown {
  return { upstreamVersion: '1.0.0.post1', entries };
}

describe('[reply-corpus] parseReplyCorpus', () => {
  it('reads an entry with and without an expected class', () => {
    const judged = { ...entry, id: 'a-2', expectedClass: 'no_record', text: 'Not found.' };
    expect(parseReplyCorpus(corpusOf(entry, judged))).toEqual(corpusOf(entry, judged));
  });

  it.each([
    ['no version', { entries: [entry] }, 'upstreamVersion'],
    ['an empty text', corpusOf({ ...entry, text: ' ' }), 'a-1: text'],
    ['no source', corpusOf({ ...entry, source: undefined }), 'a-1: source'],
    ['an unknown class', corpusOf({ ...entry, observedClass: 'dnoe' }), 'a-1: observedClass'],
    ['an unknown expectation', corpusOf({ ...entry, expectedClass: '' }), 'a-1: expectedClass'],
    ['a misspelt key', corpusOf({ ...entry, expected: 'done' }), 'a-1: expected'],
    ['the same id twice', corpusOf(entry, { ...entry, text: 'Gone.' }), 'a-1: id'],
    ['the same text twice', corpusOf(entry, { ...entry, id: 'a-2' }), 'a-2: text'],
  ])('refuses %s, and says which entry and key', (_what, value, message) => {
    expect(() => parseReplyCorpus(value)).toThrow(message);
  });
});

describe('[reply-corpus] the committed corpus', () => {
  const corpus = loadReplyCorpus();

  it('is written the way record.ts writes it, so a class change is a one-line difference', () => {
    expect(readFileSync(CORPUS_FILE, 'utf8')).toBe(serialiseReplyCorpus(corpus));
  });

  it.each(REPLY_CLASSES)('has more than one reply read as %s', (replyClass) => {
    const read = corpus.entries.filter((candidate) => candidate.observedClass === replyClass);
    expect(read.length).toBeGreaterThan(1);
  });

  it.each([
    ['government-issued photo ID', 'wants_id', undefined],
    ['driver licence', 'unclear', 'wants_id'],
    ['unsubscribed', 'unclear', 'unclear'],
    ['I am out of the office until Monday', 'unclear', 'received'],
  ])('keeps what the research saw: "%s" is read as %s', (words, observed, expected) => {
    const found = corpus.entries.filter(
      (candidate) =>
        candidate.text.includes(words) &&
        candidate.observedClass === observed &&
        (expected === undefined || candidate.expectedClass === expected),
    );
    expect(found).not.toEqual([]);
  });

  it('holds no address or link outside example.org, and no long number', () => {
    const texts = corpus.entries.map((candidate) => candidate.text).join('\n');
    const domains = [...texts.matchAll(/(?:@|https?:\/\/)([\w.-]*\w)/g)].map((match) => match[1]);
    expect(domains.filter((domain) => !/^(?:.+\.)?example\.org$/.test(domain ?? ''))).toEqual([]);
    expect(texts.match(/\+?\d(?:[ ()-]?\d){8,}/g)).toBeNull();
  });
});
