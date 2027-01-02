import { PersonFolderError, type PersonFolderProblem } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { Worker } from './worker.js';

/** Notes what is called, in order. `fail` makes one of the calls fail. */
function world(fail: Readonly<Record<string, Error>> = {}, hasEnded = true) {
  const calls: string[] = [];
  const logger = new RecordingLogger();
  const call = (name: string) => (): Promise<void> => {
    calls.push(name);
    const error = fail[name];
    return error === undefined ? Promise.resolve() : Promise.reject(error);
  };
  const worker = new Worker({
    folders: { setUp: call('setUp') },
    newFolders: { makeMissing: call('makeMissing') },
    pastedAnswers: { removeLeft: call('removeLeft') },
    runner: {
      start: () => {
        calls.push('start');
      },
      stop: () => {
        calls.push('stop');
        return Promise.resolve(hasEnded);
      },
    },
    scheduler: {
      start: () => {
        calls.push('startRounds');
      },
      stop: call('stopRounds'),
    },
    upToDate: {
      start: () => {
        calls.push('look');
      },
      stop: call('stopLooking'),
    },
    logger,
  });
  return { calls, logger, worker };
}

const problem = (kind: PersonFolderProblem): Error =>
  new PersonFolderError(kind, 'Words of the app', 'everybody');

describe('[job-cycle] the start of the jobs', () => {
  it('sets up the folders first, then those of new people, and only then looks and starts jobs', async () => {
    const { calls, logger, worker } = world();
    await worker.setUp();
    expect(calls).toEqual(['removeLeft', 'setUp', 'makeMissing']);
    worker.start();
    expect(calls.slice(3)).toEqual(['look', 'start', 'startRounds']);
    expect(logger.entries).toEqual([]);
  });

  it.each([
    ['no-data', 'DISK-02'],
    ['unsafe', 'DISK-02'],
    ['disk', 'DISK-01'],
  ] as const)('starts no job when the folders are %s, and says so', async (kind, problemCode) => {
    const { calls, logger, worker } = world({ setUp: problem(kind) });
    await worker.setUp();
    worker.start();
    expect(calls).toEqual(['removeLeft', 'setUp']);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message:
          'No job can start, because the folders of the people cannot be used. So no letters are ' +
          'written. Everything else works. Start the app again once that is solved. The ' +
          `troubleshooting page says more, under ${problemCode}`,
        fields: {
          error: 'PersonFolderError',
          problem: kind,
          affects: 'everybody',
          reason: 'Words of the app',
          problemCode,
        },
      },
    ]);
  });

  it('starts no job either when nobody has set anything up', () => {
    const { calls, worker } = world();
    worker.start();
    expect(calls).toEqual([]);
  });

  it.each(['setUp', 'makeMissing'])('passes on what the database says in %s', async (name) => {
    const error = new Error('No answer');
    const { calls, worker } = world({ [name]: error });
    await expect(worker.setUp()).rejects.toBe(error);
    worker.start();
    expect(calls).not.toContain('start');
  });

  it.each([true, false])('says whether every job has ended: %s', async (hasEnded) => {
    const { calls, worker } = world({}, hasEnded);
    expect(await worker.stop()).toBe(hasEnded);
    expect(calls).toEqual(['stop', 'stopLooking', 'stopRounds']);
  });
});
