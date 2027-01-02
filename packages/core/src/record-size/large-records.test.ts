import {
  FakePersonFolders,
  FakePersonRepository,
  FakeRecordSizes,
  FakeTimers,
  RecordingLogger,
} from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { asAccountId, asJobId, asPersonId, type PersonId } from '../ids.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job, JobKind } from '../jobs/job.js';
import { LargeRecords } from './large-records.js';

const MIB = 1024 * 1024;
const DAY = 24 * 60 * 60_000;
const ZOE = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const BEN = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const OWNER = asAccountId('acc00000-0000-4000-8000-000000000001');
const MARKER = '/data/people/made-up-private-value';
const HOLD: JobHold = {
  stop: new AbortController().signal,
  confirm: () => Promise.resolve(true),
};

describe('[record-size-warning] a record that gets too large to read', () => {
  let logger: RecordingLogger;
  let timers: FakeTimers;
  let sizes: FakeRecordSizes;
  let people: FakePersonRepository;
  let records: LargeRecords;

  beforeEach(async () => {
    logger = new RecordingLogger();
    timers = new FakeTimers();
    sizes = new FakeRecordSizes();
    people = new FakePersonRepository();
    const folders = new FakePersonFolders(people);
    await folders.setUp();
    for (const id of [ZOE, BEN]) {
      people.addWithoutProfile(id, OWNER);
      await folders.create(id);
    }
    records = new LargeRecords({ people, sizes, timers, logger });
  });

  /** One job, which leaves a record of this size. */
  const job = async (
    size: number | undefined,
    kind: JobKind = 'prepare',
    personId: PersonId = ZOE,
    result: () => Promise<JobResult> = () => Promise.resolve({ outcome: 'done' }),
  ): Promise<JobResult | undefined> => {
    const handler: JobHandler = {
      run: () => {
        if (size !== undefined) sizes.set(personId, size);
        return result();
      },
    };
    const around = records.around({ [kind]: handler })[kind];
    return around?.run({ id: asJobId('job-1'), personId, kind } as Job, HOLD);
  };
  const large = (bytes: number, personId = ZOE) => ({
    level: 'warn',
    message: expect.stringMatching(/getting very large/) as string,
    fields: { personId, problemCode: 'RECORD-03', bytes, limitBytes: 32 * MIB },
  });

  it('is in the log with its size and the id after the job that left it, and nothing else of the person is', async () => {
    expect(await job(16 * MIB)).toEqual({ outcome: 'done' });
    expect(logger.entries).toEqual([large(16 * MIB)]);
    expect(records.isLarge(ZOE)).toBe(true);
    expect(records.isLarge(BEN)).toBe(false);
    expect(records.largest()).toEqual({ people: 1, bytes: 16 * MIB, limitBytes: 32 * MIB });
  });

  it('says nothing about a smaller one, or when there is none', async () => {
    await job(16 * MIB - 1);
    await job(undefined, 'prepare', BEN);
    await records.look();
    expect(logger.entries).toEqual([]);
    expect(records.isLarge(ZOE)).toBe(false);
    expect(records.largest()).toBeUndefined();
  });

  it('is not in the log after every job, but again after another MiB, and after a week', async () => {
    await job(16 * MIB);
    for (let count = 1; count <= 20; count += 1) await job(16 * MIB + count * 1000);
    await records.look();
    expect(logger.entries).toHaveLength(1);
    await job(17 * MIB);
    expect(logger.entries).toHaveLength(2);
    await timers.advance(7 * DAY - 1);
    await records.look();
    expect(logger.entries).toHaveLength(2);
    await timers.advance(1);
    await records.look();
    expect(logger.entries.slice(1)).toEqual([large(17 * MIB), large(17 * MIB)]);
  });

  it('is found at the start of the app, for everybody, also when no job runs', async () => {
    sizes.set(ZOE, 20 * MIB).set(BEN, 33 * MIB);
    await records.look();
    expect(logger.entries).toEqual(
      expect.arrayContaining([large(20 * MIB), large(33 * MIB, BEN)]) as unknown,
    );
    expect(records.largest()).toMatchObject({ people: 2, bytes: 33 * MIB });
  });

  it('is over when a smaller copy was put back, and new when it grows again', async () => {
    await job(20 * MIB);
    sizes.set(ZOE, 1000);
    await records.look();
    expect(records.isLarge(ZOE)).toBe(false);
    await job(20 * MIB);
    expect(logger.entries).toHaveLength(2);
  });

  it('says when one look for replies added more than 1 MiB, also to a small record', async () => {
    sizes.set(ZOE, 1000);
    await job(1000 + MIB, 'read_replies');
    expect(logger.entries).toEqual([]);
    await job(1000 + 2 * MIB + 1, 'read_replies');
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringMatching(/look for replies added a lot/) as string,
        fields: {
          personId: ZOE,
          problemCode: 'RECORD-03',
          addedBytes: MIB + 1,
          bytes: 1000 + 2 * MIB + 1,
          limitBytes: 32 * MIB,
        },
      },
    ]);
    // Letters can add that much, and there is no mail to look for then.
    await job(10 * MIB, 'prepare');
    expect(logger.entries).toHaveLength(1);
  });

  it('notices it also after a job that failed', async () => {
    const error = new Error('made up');
    await expect(job(16 * MIB, 'read_replies', ZOE, () => Promise.reject(error))).rejects.toBe(
      error,
    );
    expect(logger.entries).toHaveLength(2);
    expect(records.isLarge(ZOE)).toBe(true);
  });

  it('[failure-contract] changes no job when the size cannot be read, and says so without a path', async () => {
    sizes.fail(new Error(MARKER));
    expect(await job(undefined, 'read_replies')).toEqual({ outcome: 'done' });
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringMatching(/could not look how large/) as string,
        fields: { personId: ZOE, problemCode: 'APP-01', error: 'Error' },
      },
    ]);
    // Without a size from before, nobody knows what the look added.
    sizes.fail(undefined);
    sizes.failOnce(new Error(MARKER));
    await job(5 * MIB, 'read_replies');
    expect(logger.entries).toHaveLength(2);
    expect(logger.contains(MARKER)).toBe(false);
  });

  it('[failure-contract] goes on with the others when one cannot be looked at, and has one entry for all of them', async () => {
    sizes.set(ZOE, 20 * MIB);
    await records.look();
    sizes.fail(new Error(MARKER));
    await records.look();
    expect(logger.entries.slice(1)).toEqual([
      {
        level: 'warn',
        message: expect.stringMatching(/could not look how large/) as string,
        fields: { people: 2, problemCode: 'APP-01', error: 'Error' },
      },
    ]);
    // What was known stays.
    expect(records.isLarge(ZOE)).toBe(true);
  });
});
