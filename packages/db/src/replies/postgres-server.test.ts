import {
  asReplyId,
  lookAt,
  type PersonId,
  type ReplyRepository,
  type SeenMail,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { eq, sql, type SQL } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { seedPeople } from '../requests/test-support.js';
import { APP } from '../test-support.js';
import { createReplyRepository } from './index.js';
import {
  CONTRACT_PEOPLE,
  ann,
  ben,
  content,
  daysLater,
  mail,
  reply,
} from './reply-repository-contract.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

interface App {
  readonly database: PostgresAppDatabase;
  readonly replies: ReplyRepository;
}

/** A new database with two processes on it, each with connections of its own. It is gone afterwards. */
async function withProcesses(
  run: (one: App, two: App) => Promise<void>,
  isolation = 'read committed',
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_replies_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = async (): Promise<App> => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    const database = await preparePostgres(connection, APP);
    return { database, replies: createReplyRepository(database) };
  };
  try {
    const [one, two] = [await open(), await open()];
    try {
      await seedPeople(one.database, CONTRACT_PEOPLE);
      await run(one, two);
    } finally {
      await Promise.all([one.database.close(), two.database.close()]);
    }
  } finally {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

/** Holds a row, as a change does that is not finished, until it is told to let go. */
async function holdRow(
  { database }: App,
  row: SQL,
): Promise<{ readonly letGo: () => void; readonly gone: Promise<void> }> {
  const [isHeld, isDone] = [signal(), signal()];
  const gone = database.db.transaction(async (tx) => {
    await tx.execute(sql`${row} for no key update`);
    isHeld.give();
    await isDone.given;
  });
  await Promise.race([isHeld.given, gone]);
  return { letGo: isDone.give, gone };
}

function signal(): { readonly given: Promise<void>; readonly give: () => void } {
  let give = (): void => undefined;
  const given = new Promise<void>((resolve) => {
    give = resolve;
  });
  return { given, give };
}

/** Until so many connections to the database wait for a row that somebody else holds. */
async function untilWaiting({ database }: App, howMany: number): Promise<void> {
  const waiting = sql`select count(*)::int as waiting from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`;
  for (;;) {
    const { rows } = (await database.db.execute(waiting)) as pg.QueryResult<{ waiting: number }>;
    if ((rows[0]?.waiting ?? 0) >= howMany) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const ROUNDS = 40;
const rounds = Array.from({ length: ROUNDS }, (_, round) => String(round));

/** So many mails with these ids. Each process gives their replies ids of its own. */
const mailsOf = (round: string, process: string, howMany = 10): readonly SeenMail[] =>
  Array.from({ length: howMany }, (_, index) => {
    const name = `${round}-${String(index)}`;
    return mail(reply(`${process}-${name}`), `<${name}@example.org>`);
  });

const contentsOf = async ({ replies }: App, person: PersonId): Promise<readonly string[]> =>
  (await replies.list(person)).replies.map(({ content }) => content);

// These take a few seconds. The limit is for a machine that is busy with others.
describe.skipIf(serverUrl === undefined)(
  '[reply-text] real Postgres server',
  { timeout: 60_000 },
  () => {
    // An operator can choose a stricter level. A save would then not see what was saved while it waited
    // for its turn, so the app asks for this one itself.
    it.each(['read committed', 'repeatable read', 'serializable'])(
      'stores a mail once that two processes read at the same moment (%s)',
      async (isolation) => {
        await withProcesses(async (one, two) => {
          for (const round of rounds) {
            const [byOne, byTwo] = await Promise.all([
              one.replies.add(ann, mailsOf(round, 'a')),
              // The other way round, so that each could wait for what the other one has.
              two.replies.add(ann, mailsOf(round, 'b').toReversed()),
            ]);
            expect([...(byOne ?? []), ...(byTwo ?? [])]).toHaveLength(10);
          }
          const { replies } = await one.replies.list(ann);
          expect(replies).toHaveLength(10 * ROUNDS);
          const names = replies.map(({ id }) => id.slice(2));
          expect(new Set(names).size).toBe(10 * ROUNDS);
        }, isolation);
      },
    );

    it('takes one of two changes of a text that come at the same moment', async () => {
      await withProcesses(async (one, two) => {
        const id = asReplyId('r1');
        const words = (text: string) => content({ sender: '', subject: '', text });
        await one.replies.add(ann, [mail(reply('r1', 'alpha', { content: undefined }))]);
        let before: string | undefined;
        for (const round of rounds) {
          const [byOne, byTwo] = [`one ${round}`, `two ${round}`];
          const results = await Promise.all([
            one.replies.pasteText(ann, id, words(byOne), daysLater(1), before),
            two.replies.pasteText(ann, id, words(byTwo), daysLater(1), before),
          ]);
          expect([...results].sort()).toEqual(['changed', 'saved']);
          before = results[0] === 'saved' ? byOne : byTwo;
          expect(await one.replies.find(ann, id)).toMatchObject({ content: words(before) });
        }
      });
    });

    it('keeps no text of a reply that is stored while the switch goes off', async () => {
      await withProcesses(async (one, two) => {
        await two.replies.add(ben, mailsOf('ben', 'b'));
        for (const round of rounds) {
          const [added, stopped] = await Promise.all([
            one.replies.add(ann, mailsOf(round, 'a')),
            two.replies.chooseReplyTexts(ann, 'nothing', Infinity),
          ]);
          expect(added).toHaveLength(10);
          expect(stopped).toMatchObject({ chosen: true });
          expect(new Set(await contentsOf(one, ann))).toEqual(new Set(['switched-off']));
          await one.replies.chooseReplyTexts(ann, 'read-by-the-app', 0);
        }
        expect(new Set(await contentsOf(one, ben))).toEqual(new Set(['kept']));
      });
    });

    it('[retention] deletes what is too old while everything else goes on', async () => {
      await withProcesses(async (one, two) => {
        const [first, later] = [lookAt(daysLater(95), 100), lookAt(daysLater(101), 100)];
        for (const round of rounds) {
          const [ofAnn, ofBen] = [
            mailsOf(`ann-${round}`, 'a', 40),
            mailsOf(`ben-${round}`, 'b', 40),
          ];
          await one.replies.add(ann, ofAnn);
          await one.replies.add(ben, ofBen);
          await one.replies.removeOld(first);
          const [byOne, byTwo] = await Promise.all([
            one.replies.removeOld(later),
            two.replies.removeOld(later),
            two.replies.chooseReplyTexts(ann, 'nothing', Infinity),
            one.replies.markRead(ben, asReplyId(`b-ben-${round}-0`), daysLater(1)),
            two.replies.markRead(ben, asReplyId(`b-ben-${round}-39`), daysLater(1)),
          ]);
          expect(byOne + byTwo).toBeLessThanOrEqual(80);
          // What another one held at that moment goes at the next look.
          await two.replies.removeOld(later);
          expect(await contentsOf(two, ben)).not.toContain('kept');
          expect(await contentsOf(two, ann)).not.toContain('kept');
          await one.replies.chooseReplyTexts(ann, 'read-by-the-app', 0);
        }
      });
    });

    it('asks again when one more reply comes while the switch goes off', async () => {
      await withProcesses(async (one, two) => {
        await one.replies.add(ann, mailsOf('first', 'a', 1));
        const holder = await holdRow(one, sql`select from person where id = ${ann}`);
        // Both wait for their turn, so the new reply is not there yet when the switch goes off.
        const added = two.replies.add(ann, mailsOf('second', 'b', 1));
        await untilWaiting(one, 1);
        const stopped = one.replies.chooseReplyTexts(ann, 'nothing', 1);
        await untilWaiting(one, 2);
        holder.letGo();
        expect(await added).toHaveLength(1);
        expect(await stopped).toEqual({ chosen: false, replies: 2 });
        expect(await contentsOf(one, ann)).toEqual(['kept', 'kept']);
        expect(await one.replies.chooseReplyTexts(ann, 'nothing', 2)).toMatchObject({
          chosen: true,
        });
      });
    });

    it('[retention] deletes what is too old without waiting for what somebody else holds', async () => {
      await withProcesses(async (one, two) => {
        const [first, later] = [lookAt(daysLater(95), 100), lookAt(daysLater(101), 100)];
        await one.replies.add(ann, mailsOf('old', 'a', 3));
        await one.replies.removeOld(first);
        const holder = await holdRow(one, sql`select from reply where id = 'a-old-1'`);
        try {
          const removed = two.replies.removeOld(later);
          const waited = untilWaiting(one, 1).then(() => 'waits');
          expect(await Promise.race([removed, waited])).toBe(2);
        } finally {
          holder.letGo();
        }
        await holder.gone;
        expect(await two.replies.removeOld(later)).toBe(1);
      });
    });

    it('[isolation-rule-1] leaves nothing of a person who is deleted while a reply is stored', async () => {
      await withProcesses(async (one, two) => {
        const { db, schema } = one.database;
        const { account, person, reply: replies, seenMail } = schema;
        const [owner] = await db.select().from(account);
        for (const round of rounds) {
          await Promise.all([
            one.replies.add(ann, mailsOf(round, 'a')),
            two.replies.removeOld(lookAt(daysLater(95), 100)),
            two.database.db.delete(person).where(eq(person.id, ann)),
          ]);
          expect(await db.select().from(replies)).toEqual([]);
          expect(await db.select().from(seenMail)).toEqual([]);
          await db.insert(person).values({
            id: ann,
            ownerAccountId: owner?.id ?? '',
            displayName: 'Synthetic',
            reviewMode: 'every_batch',
            status: 'active',
          });
        }
      });
    });
  },
);
