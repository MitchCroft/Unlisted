import {
  AccessService,
  Events,
  RequestReadModel,
  UpToDate,
  asAccountId,
  asPersonId,
  type RecordMark,
} from '@unlisted/core';
import {
  FakeClock,
  FakeTimers,
  RecordingLogger,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createEventRepository } from '../notifications/index.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { START } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { recordOf, seedPeople, testDatabases } from './test-support.js';

/** The parts together, with real databases. All data is synthetic. */

const owner = asAccountId('account-owner');
const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const MARKER = 'marker-of-a-letter@example.org';
const REFS = ['req-0000000a', 'req-0000000b', 'req-0000000c'];
const DRAFTS = { ...recordOf(REFS, MARKER, 'draft'), fingerprint: 'drafts' };
const { requests, ...rest } = recordOf(REFS, MARKER, 'sent');
/** With what upstream notes about the one letter that it mailed. */
const SENT = {
  ...rest,
  fingerprint: 'sent',
  requests: requests.map((request) =>
    request.sentAt === undefined
      ? request
      : {
          ...request,
          log: [...request.log, 'Letter sent.'],
          wentLines: [{ line: request.log.length, what: 'first-letter' as const }],
          letterIds: [`<1.${MARKER}>`],
        },
  ),
};
const left = (fingerprint: string): RecordMark => ({ kind: 'left', fingerprint });

/** One process of the app. `mayTell` is false when it ends right before it tells anybody. */
function process(database: SqliteAppDatabase, record: typeof DRAFTS, name: string, mayTell = true) {
  const repository = createRequestRepository(database);
  const [clock, timers, logger] = [new FakeClock(START), new FakeTimers(), new RecordingLogger()];
  let number = 0;
  const ids = { newId: () => `${name}-${String((number += 1))}` };
  const events = new Events({
    repository: createEventRepository(database),
    access: new AccessService(database.accessRepository),
    outside: { send: () => undefined },
    clock,
    ids,
    logger,
  });
  const upToDate = new UpToDate({
    readModel: new RequestReadModel({
      jobs: noJobsKnown,
      gateway: { readRecord: () => Promise.resolve(record) },
      repository,
      sendings: nothingInDoubt,
      clock,
      logger,
    }),
    repository,
    events: mayTell ? events : { raise: () => Promise.reject(new Error('It is gone')) },
    mailboxes: { needsNewConnection: () => Promise.resolve() },
    ids,
    timers,
    logger,
  });
  return { logger, repository, timers, upToDate };
}

describe.each(testDatabases())('[events] news that nobody was told yet in %s', (_name, open) => {
  it('is told once by two processes after a third one is gone, and holds no text', async () => {
    const database = await open();
    try {
      await seedPeople(database, [[ann, owner]]);
      const first = process(database, DRAFTS, 'first', false);
      await first.repository.replaceMark(ann, { kind: 'none' }, left('drafts'));
      await first.upToDate.bringUpToDate(ann);
      await first.repository.replaceMark(ann, left('drafts'), left('sent'));
      const gone = process(database, SENT, 'gone', false);
      gone.upToDate.start();
      await gone.timers.advance(0);
      // Everything is in this row that the person was not told, and no text of any kind.
      const { db, schema } = database;
      const rows = await db
        .select({ all: sql<string>`${schema.untoldNews.happened}` })
        .from(schema.untoldNews);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(MARKER);
      await gone.upToDate.stop();

      const both = [process(database, SENT, 'one'), process(database, SENT, 'other')];
      for (const each of both) each.upToDate.start();
      await Promise.all(both.map(({ timers }) => timers.advance(0)));
      await expect.poll(() => first.repository.listNews()).toEqual([]);
      const page = await createEventRepository(database).list(owner, [ann], {
        onlyUnread: false,
        after: undefined,
        atMost: 10,
      });
      expect(page?.messages).toMatchObject([
        { kind: 'batch_sent', payload: { firstLetters: [REFS[0]] } },
      ]);
      await Promise.all(both.map(({ upToDate }) => upToDate.stop()));
      expect(await first.repository.listBehind()).toEqual([]);
      for (const { logger } of both) expect(logger.entries).toEqual([]);
    } finally {
      await database.close();
    }
  });
});
