import {
  AccessService,
  Events,
  Messages,
  asAccountId,
  asJobId,
  asPersonId,
  asRequestRef,
  type AccountId,
  type Actor,
  type EventId,
} from '@unlisted/core';
import { FakeClock, RecordingLogger, SequentialIdGenerator } from '@unlisted/testing';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { testDatabases } from '../requests/test-support.js';
import { START, seedAccounts, seedPerson } from '../test-support.js';
import { createEventRepository } from './index.js';

/** The parts together, with a real database and the real access check. All data is synthetic. */

const actor = (accountId: AccountId): Actor => ({ accountId, role: 'user' });
const [olive, manager, viewer] = ['olive', 'manager', 'viewer'].map(asAccountId) as [
  AccountId,
  AccountId,
  AccountId,
];
const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');

describe.each(testDatabases())('[notify-routing] messages about a person in %s', (_name, open) => {
  it('are for whoever may see them at that moment, also after a share changes', async () => {
    const database = await open();
    try {
      const { db, schema } = database;
      const { account, person, personAccess } = schema;
      await db.insert(account).values(seedAccounts([olive, manager, viewer]));
      await db.insert(person).values(seedPerson(ann, olive));
      await db.insert(personAccess).values([
        { personId: ann, accountId: manager, rights: 'manage' },
        { personId: ann, accountId: viewer, rights: 'view' },
      ]);
      const outside: [EventId, readonly string[]][] = [];
      const parts = {
        repository: createEventRepository(database),
        access: new AccessService(database.accessRepository),
        clock: new FakeClock(START),
        logger: new RecordingLogger(),
      };
      const messages = new Messages(parts);
      const events = new Events({
        ...parts,
        ids: new SequentialIdGenerator(),
        outside: {
          send: ({ id }, to) => {
            outside.push([id, to.map(({ accountId }) => accountId)]);
          },
        },
      });
      const raise = (job: string): Promise<void> =>
        events.raise(ann, asJobId(job), [
          { kind: 'reply_received', payload: { requests: [asRequestRef('req-00000001')] } },
        ]);
      const unreadOf = async (who: AccountId): Promise<number | undefined> =>
        (await messages.list(actor(who)))?.unread;
      const setRight = (rights: 'view' | 'manage'): PromiseLike<unknown> =>
        db.update(personAccess).set({ rights }).where(eq(personAccess.accountId, manager));

      await raise('job-1');
      await raise('job-1');
      expect(outside.map(([, to]) => to)).toEqual([[manager, olive]]);
      expect(await unreadOf(olive)).toBe(1);
      expect(await unreadOf(manager)).toBe(1);
      expect(await unreadOf(viewer)).toBe(0);

      // Whoever may only look at the person now keeps what they were told, and is told no more.
      await setRight('view');
      await raise('job-2');
      expect(outside.at(-1)?.[1]).toEqual([olive]);
      expect(await unreadOf(olive)).toBe(2);
      expect(await unreadOf(manager)).toBe(1);

      await db.delete(personAccess).where(eq(personAccess.accountId, manager));
      expect(await unreadOf(manager)).toBe(0);
      expect(parts.logger.entries).toEqual([]);
    } finally {
      await database.close();
    }
  });
});
