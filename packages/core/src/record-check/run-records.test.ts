import { describe, expect, it } from 'vitest';
import { asPersonId } from '../ids.js';
import { OutsideGuardedJobError, RecordReplacedError, RunRecords } from './run-records.js';

const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const ben = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002');

describe('[isolation-rule-7] what upstream left in the folder of a person who has a job', () => {
  it('is what was there before when upstream was not called', () => {
    const runs = new RunRecords();
    runs.begin(ann, 'one');
    runs.begin(ben, undefined);
    expect(runs.end(ann)).toEqual({ kind: 'left', fingerprint: 'one' });
    expect(runs.end(ben)).toEqual({ kind: 'none' });
    expect(runs.end(ben)).toBeUndefined();
  });

  it('is what the last call left, for each person', () => {
    const runs = new RunRecords();
    runs.begin(ann, undefined);
    runs.begin(ben, 'of ben');
    for (const [before, after] of [
      [undefined, undefined],
      [undefined, 'one'],
      ['one', 'one'],
      ['one', 'two'],
    ]) {
      runs.starts(ann, before);
      runs.ended(ann, { fingerprint: after });
    }
    expect(runs.end(ann)).toEqual({ kind: 'left', fingerprint: 'two' });
    expect(runs.end(ben)).toEqual({ kind: 'left', fingerprint: 'of ben' });
  });

  it('does not let upstream work on any other record', () => {
    const runs = new RunRecords();
    const isRefused = (fingerprint: string | undefined): void => {
      expect(() => {
        runs.starts(ann, fingerprint);
      }).toThrow(RecordReplacedError);
    };
    runs.begin(ann, undefined);
    isRefused('one');
    runs.begin(ann, 'one');
    isRefused('two');
    isRefused(undefined);
    runs.starts(ann, 'one');
    runs.ended(ann, { fingerprint: 'two' });
    isRefused('one');
    expect(runs.end(ann)).toEqual({ kind: 'left', fingerprint: 'two' });
  });

  it('is lost, or cannot be read, and then upstream is not called again', () => {
    const error = new Error('damaged');
    for (const [seen, left] of [
      [{ fingerprint: undefined }, { kind: 'lost' }],
      [{ error }, { kind: 'unreadable', error }],
    ] as const) {
      const runs = new RunRecords();
      runs.begin(ann, 'one');
      runs.starts(ann, 'one');
      runs.ended(ann, seen);
      for (const fingerprint of [undefined, 'one']) {
        expect(() => {
          runs.starts(ann, fingerprint);
        }).toThrow(RecordReplacedError);
      }
      expect(runs.end(ann)).toEqual(left);
    }
  });

  it('counts only during a job, so nothing calls upstream outside one, and the error says that', () => {
    const runs = new RunRecords();
    const callsUpstream = (): void => {
      runs.starts(ann, undefined);
    };
    expect(callsUpstream).toThrow(OutsideGuardedJobError);
    runs.begin(ann, undefined);
    runs.starts(ann, undefined);
    runs.end(ann);
    // The job did not wait for upstream.
    runs.ended(ann, { fingerprint: 'late' });
    expect(callsUpstream).toThrow(OutsideGuardedJobError);
    expect(runs.end(ann)).toBeUndefined();
  });
});
