import { describe, expect, it } from 'vitest';
import type { CorpusEntry, ReplyCorpus } from './corpus.js';
import { compareReplay, formatReplayReport, isRecordingWrong } from './replay.js';

const erased: CorpusEntry = {
  id: 'made-up-1',
  source: 'made up',
  observedClass: 'done',
  text: 'We have erased your details.',
};
const licence: CorpusEntry = {
  id: 'made-up-2',
  source: 'made up',
  observedClass: 'unclear',
  expectedClass: 'wants_id',
  text: 'Please send your driver licence.\nThank you | goodbye',
};
const waiting: CorpusEntry = {
  id: 'made-up-3',
  source: 'made up',
  observedClass: 'received',
  text: 'We are looking into it.',
};
const corpus: ReplyCorpus = { upstreamVersion: 'old', entries: [erased, licence, waiting] };

function replay(
  classes: readonly string[],
  upstreamVersion = 'new',
): ReturnType<typeof compareReplay> {
  return compareReplay(corpus, { upstreamVersion, classes });
}

describe('[reply-corpus] compareReplay', () => {
  it('finds no change when every class is as recorded', () => {
    expect(replay(['done', 'unclear', 'received'])).toMatchObject({
      recordedVersion: 'old',
      replayedVersion: 'new',
      checked: 3,
      changes: [],
    });
  });

  it('names each text whose class changed', () => {
    expect(replay(['received', 'unclear', 'refused']).changes).toEqual([
      { entry: erased, now: 'received' },
      { entry: waiting, now: 'refused' },
    ]);
  });

  it.each(['done', 'no_record'])('puts a text that is now read as %s first', (closing) => {
    expect(replay(['received', 'wants_id', closing]).changes[0]).toEqual({
      entry: waiting,
      now: closing,
    });
  });

  it('lists the texts that are still misread, changed or not', () => {
    expect(replay(['done', 'unclear', 'received']).misreads).toEqual([
      { entry: licence, now: 'unclear' },
    ]);
    expect(replay(['done', 'refused', 'received']).misreads).toEqual([
      { entry: licence, now: 'refused' },
    ]);
    expect(replay(['done', 'wants_id', 'received']).misreads).toEqual([]);
  });

  it('refuses a run that did not answer for every text', () => {
    expect(() => replay(['done', 'unclear'])).toThrow('2 classes for 3 texts');
  });
});

describe('[reply-corpus] isRecordingWrong', () => {
  it('leaves a class change on another upstream version for review', () => {
    expect(isRecordingWrong(replay(['no_record', 'unclear', 'received']))).toBe(false);
  });

  it('is true when the version that was recorded answers differently', () => {
    expect(isRecordingWrong(replay(['no_record', 'unclear', 'received'], 'old'))).toBe(true);
    expect(isRecordingWrong(replay(['done', 'unclear', 'received'], 'old'))).toBe(false);
  });
});

describe('[reply-corpus] formatReplayReport', () => {
  it('says so when nothing changed', () => {
    const report = formatReplayReport(replay(['done', 'unclear', 'received']));
    expect(report).toContain('`old`');
    expect(report).toContain('`new`');
    expect(report).toContain('No class changed in 3 texts.');
  });

  it('gives one row per change, with both classes and the expected one', () => {
    const report = formatReplayReport(replay(['done', 'wants_id', 'refused']));
    expect(report).toContain('2 of 3 texts changed class.');
    expect(report).toContain(
      '| made-up-2 | `unclear` | `wants_id` | `wants_id` | Please send your driver licence. Thank you \\| goodbye |',
    );
    expect(report).toContain(
      '| made-up-3 | `received` | `refused` | not judged | We are looking into it. |',
    );
  });

  it('warns about a text that now closes a request, which stops upstream chasing it', () => {
    expect(formatReplayReport(replay(['done', 'unclear', 'no_record']))).toContain(
      '1 text is now read as an answer that closes the request: made-up-3.',
    );
    expect(formatReplayReport(replay(['no_record', 'unclear', 'refused']))).not.toContain(
      'closes the request',
    );
  });

  it('points out a class the app does not know', () => {
    expect(formatReplayReport(replay(['done', 'unclear', 'escalated']))).toContain(
      'Classes this app does not know: `escalated`.',
    );
  });

  it('counts the misreads that remain', () => {
    expect(formatReplayReport(replay(['done', 'unclear', 'received']))).toContain(
      '1 of 1 judged text is misread: made-up-2 (`unclear`, should be `wants_id`).',
    );
  });
});
