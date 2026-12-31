import { DatabaseError } from '@unlisted/core';
import { FakeTimers, RecordingLogger } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { SessionCleanup } from './session-cleanup.js';

const DAY = 24 * 60 * 60_000;

class MadeUpDatabaseError extends DatabaseError {
  readonly place = undefined;
}

describe('[sessions] sessions that are over', () => {
  let timers: FakeTimers;
  let logger: RecordingLogger;
  let calls: number;
  /** What the database does. */
  let removeEnded: () => Promise<number>;
  let cleanup: SessionCleanup;

  beforeEach(() => {
    timers = new FakeTimers();
    logger = new RecordingLogger();
    calls = 0;
    removeEnded = () => Promise.resolve(3);
    const sessions = {
      removeEnded: () => {
        calls += 1;
        return removeEnded();
      },
    };
    cleanup = new SessionCleanup({ sessions, timers, logger });
  });

  it('are deleted at the start, and then once a day', async () => {
    cleanup.start();
    await timers.advance(0);
    expect(calls).toBe(1);
    await timers.advance(DAY - 1);
    expect(calls).toBe(1);
    await timers.advance(1);
    expect(calls).toBe(2);
    await timers.advance(3 * DAY);
    expect(calls).toBe(5);
    expect(logger.entries).toEqual([]);
  });

  it('are tried again after a day when the database fails, which the log says once', async () => {
    const marker = 'made-up-private-value';
    removeEnded = () => Promise.reject(new MadeUpDatabaseError(marker));
    cleanup.start();
    await timers.advance(0);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'Sessions that are over could not be deleted. The app tries again in a day',
        fields: expect.objectContaining({
          problemCode: expect.any(String) as unknown,
          error: 'MadeUpDatabaseError',
        }) as unknown,
      },
    ]);
    expect(logger.contains(marker)).toBe(false);
    removeEnded = () => Promise.resolve(0);
    await timers.advance(DAY);
    expect(calls).toBe(2);
    expect(logger.entries).toHaveLength(1);
  });

  it('are left alone once the app has stopped, which waits for what still runs', async () => {
    let finish: () => void = () => undefined;
    removeEnded = () =>
      new Promise((resolve) => {
        finish = () => {
          resolve(0);
        };
      });
    cleanup.start();
    let isStopped = false;
    const stopping = cleanup.stop().then(() => (isStopped = true));
    await timers.advance(0);
    expect(isStopped).toBe(false);
    finish();
    await stopping;
    expect(timers.count).toBe(0);
    await timers.advance(2 * DAY);
    expect(calls).toBe(1);
  });

  it('are left alone when the app stops between two times', async () => {
    cleanup.start();
    await timers.advance(1);
    await cleanup.stop();
    expect(timers.count).toBe(0);
  });

  it('do not keep an app from stopping that never started', async () => {
    await expect(cleanup.stop()).resolves.toBeUndefined();
  });
});
