import {
  asJobId,
  asRequestRef,
  type RecordMark,
  type RequestRepository,
  type StoredRequests,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { APP } from '../test-support.js';
import { createRequestRepository } from './index.js';
import {
  CONTRACT_PEOPLE,
  ann,
  ben,
  changes,
  letter,
  request,
  storedOf,
  went,
} from './request-repository-contract.js';
import { seedPeople } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

/** A new database with two processes on it, each with connections of its own. */
async function withProcesses(
  run: (one: PostgresAppDatabase, two: PostgresAppDatabase) => Promise<void>,
  isolation = 'read committed',
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_requests_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = (): Promise<PostgresAppDatabase> =>
    preparePostgres(connectPostgres(url.href, new RecordingLogger()), APP);
  const databases = [await open(), await open()] as const;
  try {
    await seedPeople(databases[0], CONTRACT_PEOPLE);
    await run(...databases);
  } finally {
    await Promise.all(databases.map((database) => database.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

const ROUNDS = 40;
const NAMES = Array.from({ length: 30 }, (_, index) => `r${String(index).padStart(2, '0')}`);

/** A time of its own for each mark. */
const timeOf = (mark: string): Date =>
  new Date(Buffer.from(mark).reduce((sum, byte) => sum * 128 + byte, 0) % 8.64e15);

/** One rebuild that writes `mark` into every row, and has another number of rows for each length. */
const marked = (mark: string, names = NAMES) =>
  changes({
    readAt: timeOf(mark),
    changed: names.map((name) => request(name, { brokerName: mark })),
    removed: 'all',
    waiting: names.map((name) => letter(name, { text: mark })),
    sent: [went('r00', { text: mark })],
  });

/** What was written into the rows. More than one of them means that two rebuilds were mixed. */
const marksIn = ({ readAt, requests, waiting }: StoredRequests): string[] => {
  const marks = new Set([
    ...requests.map(({ brokerName }) => brokerName),
    ...waiting.map(({ text }) => text),
  ]);
  for (const mark of marks) expect(readAt).toEqual(timeOf(mark));
  return [...marks];
};

// These take a few seconds. The limit is for a machine that is busy with others.
describe.skipIf(serverUrl === undefined)(
  '[read-model] real Postgres server',
  { timeout: 60_000 },
  () => {
    // The second setting is one an operator can choose. A save would then not see what was saved while
    // it waited for its turn.
    it.each(['read committed', 'repeatable read'])(
      'saves one of two rebuilds that began with the same rows (%s)',
      async (isolation) => {
        await withProcesses(async (...databases) => {
          const [one, two] = databases.map(createRequestRepository) as [
            RequestRepository,
            RequestRepository,
          ];
          await one.save(ben, '', marked('of ben'));
          const ofBen = await storedOf(one, ben);
          let version = '';
          for (let round = 0; round < ROUNDS; round += 1) {
            const [a, b] = [`a-${String(round)}`, `b-${String(round)}`];
            const saved = await Promise.all([
              one.save(ann, version, marked(a)),
              two.save(ann, version, marked(b, NAMES.slice(5))),
            ]);
            expect([...saved].sort()).toEqual([false, true]);
            const stored = await storedOf(two, ann);
            expect(marksIn(stored)).toEqual([saved[0] ? a : b]);
            expect(stored.requests).toHaveLength(saved[0] ? 30 : 25);
            expect(stored.sent).toHaveLength(round + 1);
            ({ version } = stored);
          }
          expect(await storedOf(one, ben)).toEqual(ofBen);
        }, isolation);
      },
    );

    it('never shows some of the old rows and some of the new ones', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases.map(createRequestRepository) as [
          RequestRepository,
          RequestRepository,
        ];
        await one.save(ann, '', marked('0'));
        const saver = { isDone: false };
        const saving = (async () => {
          for (let round = 1; round <= ROUNDS; round += 1) {
            const { version } = await storedOf(one, ann);
            await one.save(ann, version, marked(String(round)));
          }
        })().finally(() => {
          saver.isDone = true;
        });
        const seen = new Set<string>();
        while (!saver.isDone) {
          const stored = await storedOf(two, ann);
          const marks = marksIn(stored);
          expect(marks).toHaveLength(1);
          const found = await two.find(ann, asRequestRef('r07'));
          expect(found?.waiting[0]?.text).toBe(found?.request.brokerName);
          seen.add(marks[0] ?? '');
        }
        await saving;
        expect(seen.size).toBeGreaterThan(1);
      });
    });

    it('[isolation-rule-7] gives the mark of a record to one of several who take it at once', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases.map(createRequestRepository) as [
          RequestRepository,
          RequestRepository,
        ];
        let mark: RecordMark = { kind: 'none' };
        let version = '';
        for (let round = 0; round < ROUNDS; round += 1) {
          const a: RecordMark = { kind: 'job', jobId: asJobId(`a-${String(round)}`) };
          const b: RecordMark = { kind: 'job', jobId: asJobId(`b-${String(round)}`) };
          const [byOne, byTwo, isSaved]: readonly boolean[] = await Promise.all([
            one.replaceMark(ann, mark, a),
            two.replaceMark(ann, mark, b),
            // Not in the first round: then the mark makes the row that the save would have to make.
            round > 0 && two.save(ann, version, marked(String(round))),
          ]);
          expect([byOne, byTwo].sort()).toEqual([false, true]);
          expect(isSaved).toBe(round > 0);
          const stored = await storedOf(one, ann);
          expect(stored.mark).toEqual(byOne ? a : b);
          ({ version } = stored);
          mark = byOne ? a : b;
        }
      });
    });

    it('[sent-log] keeps every letter of several that are written down at once, once each', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases.map(createRequestRepository) as [
          RequestRepository,
          RequestRepository,
        ];
        const texts = Array.from({ length: ROUNDS }, (_, index) => String(index));
        await Promise.all(
          texts.map((text, index) =>
            (index % 2 === 0 ? one : two).addSent(ann, [went('r00', { text })]),
          ),
        );
        const { sent } = await storedOf(one, ann);
        expect(sent.map(({ text }) => text).sort()).toEqual([...texts].sort());
      });
    });

    it('[isolation-rule-1] leaves nothing of a person who is deleted while a rebuild saves', async () => {
      await withProcesses(async (one, two) => {
        const { account, person } = one.schema;
        const [repository, other] = [createRequestRepository(one), createRequestRepository(two)];
        const [owner] = await one.db.select().from(account);
        for (let round = 0; round < ROUNDS; round += 1) {
          await Promise.all([
            repository.save(ann, '', marked('late')),
            two.db.delete(person).where(eq(person.id, ann)),
          ]);
          expect(await other.load(ann)).toBeUndefined();
          await one.db.insert(person).values({
            id: ann,
            ownerAccountId: owner?.id ?? '',
            displayName: 'Synthetic',
            reviewMode: 'every_batch',
            status: 'active',
          });
          expect(await storedOf(other, ann)).toMatchObject({ version: '', requests: [], sent: [] });
        }
      });
    });
  },
);
