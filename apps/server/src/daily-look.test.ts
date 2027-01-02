import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseError, asAuditEntryId, asPersonId } from '@unlisted/core';
import { FakeClock, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { openRepositories } from './compose.js';
import { DailyLook, cleanUpsFor, type CleanUp } from './daily-look.js';

const DAY = 24 * 60 * 60_000;
const MARKER = 'made-up-private-value';

class MadeUpDatabaseError extends DatabaseError {
  readonly place = undefined;
}

describe('[retention] [sessions] the daily look', () => {
  let timers: FakeTimers;
  let logger: RecordingLogger;
  /** What ran, in order. */
  let calls: string[];

  beforeEach(() => {
    timers = new FakeTimers();
    logger = new RecordingLogger();
    calls = [];
  });

  const cleanUp = (what: string, result: () => Promise<unknown> = () => Promise.resolve(3)) =>
    ({
      what,
      remove: () => {
        calls.push(what);
        return result();
      },
    }) satisfies CleanUp;
  const lookWith = (...cleanUps: CleanUp[]) => new DailyLook({ cleanUps, timers, logger });
  const failed = (what: string) => ({
    level: 'error',
    message: `${what} could not be deleted. The app tries again in a day`,
    fields: expect.objectContaining({
      problemCode: 'APP-01',
      error: 'MadeUpDatabaseError',
    }) as unknown,
  });

  it('runs every clean-up at the start, and then once a day', async () => {
    lookWith(cleanUp('One'), cleanUp('Two')).start();
    await timers.advance(0);
    expect(calls).toEqual(['One', 'Two']);
    await timers.advance(DAY - 1);
    expect(calls).toHaveLength(2);
    await timers.advance(1);
    expect(calls).toHaveLength(4);
    await timers.advance(3 * DAY);
    expect(calls).toHaveLength(10);
    expect(timers.count).toBe(1);
    expect(logger.entries).toEqual([]);
  });

  it('[failure-contract] goes on when one fails, says so without anything personal, and tries again the next day', async () => {
    let isBroken = true;
    const fail = (): Promise<unknown> =>
      isBroken ? Promise.reject(new MadeUpDatabaseError(MARKER)) : Promise.resolve(1);
    const throwAtOnce = (): Promise<unknown> => {
      if (isBroken) throw new MadeUpDatabaseError(MARKER);
      return Promise.resolve(1);
    };
    lookWith(cleanUp('One', fail), cleanUp('Two', throwAtOnce), cleanUp('Three')).start();
    await timers.advance(0);
    expect(calls).toEqual(['One', 'Two', 'Three']);
    // In any order, because none waits for another.
    expect(logger.entries).toHaveLength(2);
    expect(logger.entries).toEqual(expect.arrayContaining([failed('One'), failed('Two')]));
    expect(logger.contains(MARKER)).toBe(false);
    isBroken = false;
    await timers.advance(DAY);
    expect(calls).toEqual(['One', 'Two', 'Three', 'One', 'Two', 'Three']);
    expect(logger.entries).toHaveLength(2);
  });

  it('does not wait for one that never ends, on that day or on the next', async () => {
    lookWith(
      cleanUp('One', () => new Promise(() => undefined)),
      cleanUp('Two'),
    ).start();
    await timers.advance(DAY);
    expect(calls).toEqual(['One', 'Two', 'One', 'Two']);
  });

  it('[record-size-warning] looks at things on the same days, and says when that does not work', async () => {
    const look = (): Promise<unknown> => {
      calls.push('look');
      return calls.length === 1
        ? Promise.resolve()
        : Promise.reject(new MadeUpDatabaseError(MARKER));
    };
    new DailyLook({ cleanUps: [], looks: [{ what: 'One', look }], timers, logger }).start();
    await timers.advance(0);
    expect([calls.length, logger.entries.length]).toEqual([1, 0]);
    await timers.advance(DAY);
    expect(calls).toHaveLength(2);
    expect(logger.entries).toMatchObject([
      { level: 'error', message: 'One could not be looked at. The app tries again in a day' },
    ]);
    expect(logger.contains(MARKER)).toBe(false);
  });

  it('ends with the app, and does not hold it up', async () => {
    let fail: (error: Error) => void = () => undefined;
    const look = lookWith(cleanUp('One', () => new Promise((_, reject) => (fail = reject))));
    look.start();
    await timers.advance(0);
    look.stop();
    expect(timers.count).toBe(0);
    // The database closes under it. That is no problem that anybody has to look at.
    fail(new MadeUpDatabaseError(MARKER));
    await timers.advance(2 * DAY);
    expect(calls).toEqual(['One']);
    expect(logger.entries).toEqual([
      {
        level: 'info',
        message: 'One could not be deleted, because the app stopped. The next start tries again',
        fields: expect.objectContaining({ error: 'MadeUpDatabaseError' }) as unknown,
      },
    ]);
  });

  it('does not begin after a stop, and a stop needs no start', async () => {
    const look = lookWith(cleanUp('One'));
    look.stop();
    look.start();
    await timers.advance(2 * DAY);
    expect(calls).toEqual([]);
    expect(timers.count).toBe(0);
  });
});

describe('[audit-trail] [retention] old audit entries', () => {
  /** What runs in one process of the app on this database. */
  async function processOn(url: string, clock: FakeClock, auditKeptForDays: number | undefined) {
    const [timers, logger] = [new FakeTimers(), new RecordingLogger()];
    const database = await openRepositories({ url, clock, timers, logger, appVersion: '0.0.0' });
    const look = new DailyLook({
      cleanUps: cleanUpsFor({
        sessions: { removeEnded: () => Promise.resolve(0) },
        links: { removeOver: () => Promise.resolve(0) },
        replies: { removeOld: () => Promise.resolve() },
        audit: database.auditRepository,
        auditKeptForDays,
        logger,
      }),
      timers,
      logger,
    });
    const errors = () => logger.entries.filter(({ level }) => level === 'error');
    return { database, errors, logger, look, timers };
  }

  const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');

  /** One entry a day for 40 days, in a database file that two processes use. */
  async function withOldEntries(
    days: number | undefined,
    use: (its: {
      readonly one: Awaited<ReturnType<typeof processOn>>;
      readonly two: Awaited<ReturnType<typeof processOn>>;
      readonly clock: FakeClock;
      readonly count: () => Promise<number>;
    }) => Promise<void>,
  ): Promise<void> {
    const folder = await mkdtemp(join(tmpdir(), 'unlisted-daily-look-'));
    const clock = new FakeClock(new Date('2027-01-01T00:00:00Z'));
    const url = `sqlite:${join(folder, 'unlisted.db')}`;
    const one = await processOn(url, clock, days);
    const two = await processOn(url, clock, days);
    try {
      const { auditRepository } = one.database;
      for (let day = 0; day < 40; day += 1) {
        await auditRepository.add({
          id: asAuditEntryId(randomUUID()),
          personId: ann,
          accountId: undefined,
          action: 'person-added',
          details: {},
        });
        clock.advanceMs(DAY);
      }
      const count = async () => (await auditRepository.list(ann)).entries.length;
      expect(await count()).toBe(40);
      await use({ one, two, clock, count });
    } finally {
      for (const { look, database } of [one, two]) {
        look.stop();
        await database.close();
      }
      await rm(folder, { recursive: true });
    }
  }

  it('stay for good when there is no limit, however late it is', async () => {
    await withOldEntries(undefined, async ({ one, clock, count }) => {
      one.look.start();
      for (let year = 0; year < 30; year += 1) {
        clock.advanceMs(365 * DAY);
        await one.timers.advance(DAY);
      }
      expect(await count()).toBe(40);
      expect(one.logger.entries).toEqual([]);
    });
  });

  it('go at the start and once a day when there is one, each once with two processes', async () => {
    await withOldEntries(10, async ({ one, two, clock, count }) => {
      one.look.start();
      two.look.start();
      await one.timers.advance(0);
      await two.timers.advance(0);
      // The days count back from day 34, which two later entries confirm (decision 0015).
      expect(await count()).toBe(16);
      // What the other process has removed is not counted again.
      expect([...one.logger.entries, ...two.logger.entries]).toEqual([
        {
          level: 'info',
          message: 'Removed entries of the audit trail that were older than AUDIT_KEPT_FOR_DAYS',
          fields: { entries: 24 },
        },
      ]);
      clock.advanceMs(DAY);
      await one.timers.advance(DAY);
      await two.timers.advance(DAY);
      expect(await count()).toBe(15);
      expect([...one.errors(), ...two.errors()]).toEqual([]);
    });
  });

  it('do not go early because of a clock that is years ahead', async () => {
    await withOldEntries(365, async ({ one, clock, count }) => {
      one.look.start();
      await one.timers.advance(0);
      clock.advanceMs(20 * 365 * DAY);
      await one.timers.advance(DAY);
      expect(await count()).toBe(40);
      expect(one.logger.entries).toEqual([]);
    });
  });
});
