import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { fixtureNames, fixtureText } from './fixtures.test-helper.js';
import { waitingLetters } from './letters.js';
import { viewState } from './parse-state.js';
import { parseUpstreamRecord } from './record.js';
import { LARGEST_RECORD, MOST_PARTS, readStateFile } from './state-file.js';

type Json = Record<string, unknown>;

const draft = (ref: string): Json => ({
  ref,
  broker: 'alpha',
  state: 'draft',
  sent_at: 0,
  subject: 'Subject',
  body: 'Text',
});

/** A made-up record with one letter that waits. */
const record = (change: (state: Json, request: Json, broker: Json) => unknown): string => {
  const request = draft('req-1');
  const broker: Json = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.org' };
  const state: Json = {
    profile: { name: 'Zoë Example' },
    brokers: { alpha: broker },
    requests: { 'req-1': request },
  };
  change(state, request, broker);
  return JSON.stringify(state);
};

describe('[read-state-defensively] a record that would make a letter that went look unsent', () => {
  it.each(['profile', 'brokers', 'requests'])('is refused when it has no %s', (key) => {
    expect(parseUpstreamRecord(record(() => undefined)).requests).toHaveLength(1);
    expect(() => parseUpstreamRecord(record((state) => (state[key] = undefined)))).toThrow(
      DamagedStateError,
    );
  });

  it('is accepted for a person whose details were never saved', () => {
    const empty = '{"profile":null,"brokers":{},"requests":{}}';
    expect(parseUpstreamRecord(empty)).toEqual({ requests: [], waiting: [], mailRead: [] });
  });

  it.each([
    ['is missing', undefined],
    ['is nothing', null],
    ['is text', '1798506841'],
    ['is negative', -1],
    ['is no day at all', 1e300],
    ['is yes', true],
  ])('is refused when the time a request went %s', (_what, sentAt) => {
    const text = record((_, request) => (request['sent_at'] = sentAt));
    expect(() => parseUpstreamRecord(text)).toThrow(DamagedStateError);
  });
});

describe('[reply-text] the ids of the letters that went', () => {
  it('are there for the requests that have some', () => {
    const idsOf = (change: (state: Json, request: Json) => unknown): unknown =>
      parseUpstreamRecord(record(change)).requests.map(({ letterIds }) => letterIds);
    expect(idsOf((_, request) => (request['sent_ids'] = ['<1@example.org>']))).toEqual([
      ['<1@example.org>'],
    ]);
    expect(idsOf(() => undefined)).toEqual([undefined]);
  });
});

describe('[read-state-defensively] a record that is made to be slow', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-record-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it('is read once for each broker, however many requests and letters are for it', () => {
    const reads = { name: 0, email: 0 };
    const alpha = {
      get name() {
        reads.name += 1;
        return 'Alpha Synthetic';
      },
      get email() {
        reads.email += 1;
        return 'privacy@alpha.example.org';
      },
    };
    const refs = Array.from({ length: 50 }, (_, index) => `req-${String(index)}`);
    const state = {
      brokers: { alpha },
      requests: Object.fromEntries(refs.map((ref) => [ref, draft(ref)])),
      mail: refs.map((ref) => ({ ref, label: 'reminder', subject: 'Subject', body: 'Text' })),
    };
    expect(waitingLetters(state, viewState(state))).toHaveLength(100);
    expect(reads).toEqual({ name: 1, email: 1 });
  });

  // A broker can write 100,000 letters before the @, and upstream believes it (live-upstream.test.ts).
  it('is read when a broker has a very long name and address', () => {
    const name = 'x'.repeat(1_000_000);
    const email = `${name}@alpha.example.org`;
    const text = record((_, _request, broker) => Object.assign(broker, { name, email }));
    expect(parseUpstreamRecord(text).waiting).toMatchObject([{ brokerName: name, to: email }]);
  });

  it.each([
    ['records', '{'],
    ['lists', '['],
    ['fields', ':'],
  ])('is refused when it has too many %s', async (_what, part) => {
    writeFileSync(join(home, 'state.json'), part.repeat(MOST_PARTS));
    expect((await readStateFile(home))?.length).toBe(MOST_PARTS);
    writeFileSync(join(home, 'state.json'), part.repeat(MOST_PARTS + 1));
    await expect(readStateFile(home)).rejects.toThrow('too many parts');
  });

  it.each([
    ['in one text', `"${'{[:'.repeat(MOST_PARTS)}"`],
    ['in a text with quotes and backslashes', `"\\\\${'{[:\\"\\\\'.repeat(MOST_PARTS)}"`],
    ['between many texts', `[${'"{[:",'.repeat(MOST_PARTS)}""]`],
  ])('is read, whatever the texts in it hold (%s)', async (_what, text) => {
    writeFileSync(join(home, 'state.json'), text);
    expect((await readStateFile(home))?.length).toBe(text.length);
  });

  it('has its parts counted again after a text with quotes and backslashes', async () => {
    const text = '"\\\\" "\\"{" "\\\\\\"[" ';
    writeFileSync(join(home, 'state.json'), text + ':'.repeat(MOST_PARTS));
    expect((await readStateFile(home))?.length).toBe(text.length + MOST_PARTS);
    writeFileSync(join(home, 'state.json'), text + ':'.repeat(MOST_PARTS + 1));
    await expect(readStateFile(home)).rejects.toThrow('too many parts');
  });

  it('reaches the limit in size before the one in parts, when it is one that upstream wrote', () => {
    for (const name of fixtureNames()) {
      const { brokers, ...rest } = JSON.parse(fixtureText(name)) as Json;
      const partsIn = (value: unknown): number =>
        JSON.stringify(value)
          .replace(/"(?:[^"\\]|\\.)*"/g, '')
          .match(/[[{:]/g)?.length ?? 0;
      // The list of brokers does not grow with use. A character takes a byte or more, so a real record
      // has fewer parts for its size than this.
      const perCharacter = partsIn(rest) / JSON.stringify(rest, null, 1).length;
      expect(partsIn(brokers) + perCharacter * LARGEST_RECORD).toBeLessThan(MOST_PARTS);
    }
  });
});
