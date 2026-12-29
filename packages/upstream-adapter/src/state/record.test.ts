import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { fixtureNames, fixtureText } from './fixtures.test-helper.js';
import { waitingLetters } from './letters.js';
import { viewState } from './parse-state.js';
import { parseUpstreamRecord } from './record.js';
import { MOST_PARTS, readStateFile } from './state-file.js';
import { LONGEST_NAME } from './upstream-text.js';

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

  it.each(['name', 'email'])('is refused when a broker has a very long %s', (key) => {
    const text = (length: number): string =>
      record((_, _request, broker) => (broker[key] = 'x'.repeat(length)));
    expect(parseUpstreamRecord(text(LONGEST_NAME)).waiting).toHaveLength(1);
    expect(() => parseUpstreamRecord(text(LONGEST_NAME + 1))).toThrow(DamagedStateError);
  });

  it.each(['{', '[', ','])('is refused when it has too many of %s', async (part) => {
    writeFileSync(join(home, 'state.json'), part.repeat(MOST_PARTS));
    expect((await readStateFile(home))?.length).toBe(MOST_PARTS);
    writeFileSync(join(home, 'state.json'), part.repeat(MOST_PARTS + 1));
    await expect(readStateFile(home)).rejects.toThrow('too many parts');
  });

  it('has far more room than any recorded one needs', () => {
    for (const name of fixtureNames()) {
      const text = fixtureText(name);
      expect(text.replace(/[^[{,]/g, '').length).toBeLessThan(MOST_PARTS / 10);
      const brokers = Object.values(
        (JSON.parse(text) as { brokers: Record<string, Json> }).brokers,
      );
      const longest = Math.max(
        ...brokers.map(({ name, email }) => Math.max(String(name).length, String(email).length)),
      );
      expect(longest).toBeLessThan(LONGEST_NAME / 5);
    }
  });
});
