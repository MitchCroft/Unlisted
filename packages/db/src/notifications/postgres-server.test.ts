import { asEventId, type EventRepository } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { seedPeople } from '../requests/test-support.js';
import { APP, seedAccounts } from '../test-support.js';
import {
  CONTRACT_PEOPLE,
  START,
  alma,
  ann,
  at,
  bert,
  event,
  ref,
} from './event-repository-contract.js';
import { createEventRepository } from './index.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

interface App {
  readonly database: PostgresAppDatabase;
  readonly events: EventRepository;
}

/** A new database with two processes on it, each with connections of its own. It is gone afterwards. */
async function withProcesses(
  run: (one: App, two: App) => Promise<void>,
  isolation = 'read committed',
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_notifications_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = async (): Promise<App> => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    const database = await preparePostgres(connection, APP);
    return { database, events: createEventRepository(database) };
  };
  try {
    const [one, two] = [await open(), await open()];
    try {
      await seedPeople(one.database, CONTRACT_PEOPLE);
      await one.database.db.insert(one.database.schema.account).values(seedAccounts([bert]));
      await run(one, two);
    } finally {
      await Promise.all([one.database.close(), two.database.close()]);
    }
  } finally {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

const rounds = Array.from({ length: 40 }, (_, round) => String(round));
const ALL = { onlyUnread: false, after: undefined, atMost: 500 } as const;

// These take a few seconds. The limit is for a machine that is busy with others.
describe.skipIf(serverUrl === undefined)(
  '[notify-dedup] real Postgres server',
  { timeout: 60_000 },
  () => {
    it.each(['read committed', 'repeatable read', 'serializable'])(
      'makes one message of what two processes say about one job at the same moment (%s)',
      async (isolation) => {
        await withProcesses(async (one, two) => {
          for (const round of rounds) {
            const its = { job: `job-${round}` };
            const added = await Promise.all([
              one.events.add(event(`a-${round}`, 0, { ...its, payload: { requests: [ref(1)] } }), [
                alma,
                bert,
              ]),
              two.events.add(event(`b-${round}`, 0, { ...its, payload: { requests: [ref(2)] } }), [
                bert,
                alma,
              ]),
            ]);
            expect(added.map((each) => each?.isNew).sort()).toEqual([false, true]);
            const id = added[0]?.id ?? asEventId('none');
            expect(added[1]?.id).toBe(id);
            const message = await one.events.find(alma, id);
            expect([...(message?.payload.requests ?? [])].sort()).toEqual([ref(1), ref(2)]);
            expect(await two.events.find(bert, id)).toEqual(message);
          }
          expect((await one.events.list(alma, [ann], ALL))?.messages).toHaveLength(rounds.length);
        }, isolation);
      },
    );

    it('loses nothing that two processes add to a message that is there already', async () => {
      await withProcesses(async (one, two) => {
        for (const round of rounds) {
          const say = ({ events }: App, name: string, number: number) =>
            events.add(
              event(`${name}-${round}`, 0, {
                job: `job-${round}`,
                payload: { requests: [ref(number)] },
              }),
              [alma],
            );
          const id = (await say(one, 'first', 1))?.id ?? asEventId('none');
          await Promise.all([say(one, 'a', 2), say(two, 'b', 3), say(one, 'c', 4)]);
          const message = await two.events.find(alma, id);
          expect([...(message?.payload.requests ?? [])].sort()).toEqual([1, 2, 3, 4].map(ref));
        }
      });
    });

    it('[isolation-rule-1] leaves nothing of a person who is deleted at the same moment', async () => {
      await withProcesses(async (one, two) => {
        const { db, schema } = one.database;
        for (const round of rounds) {
          await Promise.all([
            one.events.add(event(round, 0, { job: 'job' }), [alma, bert]),
            two.events.markAll(alma, [ann], at(round), START),
            two.database.db.delete(schema.person).where(eq(schema.person.id, ann)),
          ]);
          expect(await db.select().from(schema.event)).toEqual([]);
          expect(await db.select().from(schema.notification)).toEqual([]);
          await db.insert(schema.person).values({
            id: ann,
            ownerAccountId: alma,
            displayName: 'Synthetic',
            reviewMode: 'every_batch',
            status: 'active',
          });
        }
      });
    });

    it('saves an event for whoever is left when an account is deleted at the same moment', async () => {
      await withProcesses(async (one, two) => {
        const { schema } = one.database;
        for (const round of rounds) {
          const [added] = await Promise.all([
            one.events.add(event(round), [alma, bert]),
            two.database.db.delete(schema.account).where(eq(schema.account.id, bert)),
          ]);
          expect(added).toEqual({ id: round, isNew: true });
          expect(await two.events.find(bert, asEventId(round))).toBeUndefined();
          await two.database.db.insert(schema.account).values(seedAccounts([bert]));
        }
      });
    });
  },
);
