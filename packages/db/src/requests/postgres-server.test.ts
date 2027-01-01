import { randomUUID } from 'node:crypto';
import { connect as connectSocket, createServer, type AddressInfo, type Socket } from 'node:net';
import {
  asAuditEntryId,
  asJobId,
  asRequestRef,
  whatToAct,
  type RecordMark,
  type RequestRef,
  type RequestRepository,
  type StoredRequests,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { createSendingRepository } from '../sendings/index.js';
import { APP } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { keptBackRow } from './kept-back-row.js';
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
import { guardedJobs, recordOf, seedPeople } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

/** A new database, which is gone afterwards. */
async function withDatabase(
  run: (url: URL) => Promise<void>,
  isolation = 'read committed',
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_requests_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = '${isolation}'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  try {
    await run(url);
  } finally {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

const open = (url: URL): Promise<PostgresAppDatabase> =>
  preparePostgres(connectPostgres(url.href, new RecordingLogger()), APP);

/** A new database with two processes on it, each with connections of its own. */
async function withProcesses(
  run: (one: PostgresAppDatabase, two: PostgresAppDatabase) => Promise<void>,
  isolation?: string,
): Promise<void> {
  await withDatabase(async (url) => {
    const databases = [await open(url), await open(url)] as const;
    try {
      await seedPeople(databases[0], CONTRACT_PEOPLE);
      await run(...databases);
    } finally {
      await Promise.all(databases.map((database) => database.close()));
    }
  }, isolation);
}

/** What lies between the app and the server, so that a test can take the database away. */
class Line {
  /** What happens to new connections, and to what is sent on those that are open. */
  state: 'works' | 'refuses' | 'silent' = 'works';
  private readonly sockets = new Set<Socket>();
  private readonly server = createServer((app) => {
    this.keep(app);
    if (this.state === 'refuses') app.destroy();
    if (this.state !== 'works') return;
    const server = connectSocket(Number(this.target.port || 5432), this.target.hostname);
    this.keep(server);
    app.on('data', (data) => this.state === 'silent' || server.write(data));
    server.on('data', (data) => this.state === 'silent' || app.write(data));
    app.on('close', () => server.destroy());
    server.on('close', () => app.destroy());
  });

  constructor(private readonly target: URL) {}

  async start(): Promise<URL> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const url = new URL(this.target);
    url.hostname = '127.0.0.1';
    url.port = String((this.server.address() as AddressInfo).port);
    return url;
  }

  become(state: Line['state']): void {
    this.state = state;
    if (state !== 'silent') for (const socket of this.sockets) socket.destroy();
  }

  async stop(): Promise<void> {
    const stopped = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await stopped;
  }

  private keep(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => this.sockets.delete(socket));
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

    it('[dashboard] keeps one complaint of a request when two people put it away at once', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases.map(createRequestRepository) as [
          RequestRepository,
          RequestRepository,
        ];
        const ref = asRequestRef('alpha');
        for (let round = 0; round < ROUNDS; round += 1) {
          const about = [`a-${String(round)}`, `b-${String(round)}`] as const;
          const kept = await Promise.all([
            one.putAway(ann, ref, about[0]),
            two.putAway(ann, ref, about[1]),
          ]);
          expect(kept).toEqual([true, true]);
          const all = [...(await one.listPutAway(ann))];
          expect(all).toHaveLength(1);
          expect(about).toContain(all[0]?.[1]);
          await two.bringBack(ann, ref);
          expect((await one.listPutAway(ann)).size).toBe(0);
        }
      });
    });

    it('[review-approve] loses no reminder that is set aside while another one may go again', async () => {
      await withProcesses(async (...databases) => {
        const [one, two] = databases;
        const [[, annsOwner] = []] = CONTRACT_PEOPLE;
        if (annsOwner === undefined) throw new Error('No owner');
        const requests = createRequestRepository(one);
        const sendings = createSendingRepository(two, { now: () => new Date(0) });
        const [undone, aside] = [asRequestRef('req-0000000a'), asRequestRef('req-0000000b')];
        const setAside = (ref: string, round: number) =>
          sendings.act(
            ann,
            whatToAct('set-aside', [
              { ref: asRequestRef(ref), followUp: 'reminder', fingerprint: 'a'.repeat(64) },
            ]),
            {
              ...{ id: asJobId(`${ref}-${String(round)}`), requestedBy: annsOwner },
              createdAt: new Date(round),
            },
          );
        const undo = (ref: RequestRef) =>
          requests.letReminderGo(ann, ref, [undone, aside], {
            at: new Date(0),
            entry: {
              ...{ id: asAuditEntryId(randomUUID()), personId: ann, accountId: undefined },
              ...{ action: 'reminder-wanted-again', details: { request: ref } },
            },
          });
        for (let round = 0; round < ROUNDS; round += 1) {
          expect(await setAside(undone, round)).toBe('queued');
          expect(await Promise.all([undo(undone), setAside(aside, round)])).toEqual([
            true,
            'queued',
          ]);
          expect([...(await requests.listKeptBack(ann)).requests.keys()]).toEqual([aside]);
          expect(await undo(aside)).toBe(true);
        }
      });
    });

    it('[review-approve] keeps every other reason when a reminder that was set aside may go again', async () => {
      await withProcesses(async (database) => {
        const requests = createRequestRepository(database);
        const [undone, other] = [asRequestRef('req-0000000a'), asRequestRef('req-0000000b')];
        const table = database.schema.reminderKeptBack;
        const rows = [undone, other].flatMap((ref) =>
          ['left-out', 'of-a-later-version'].map((reason) =>
            keptBackRow(ann, ref, reason, new Date(0)),
          ),
        );
        await database.db.insert(table).values(rows);
        const isUndone = await requests.letReminderGo(ann, undone, [other], {
          at: new Date(1),
          entry: {
            ...{ id: asAuditEntryId(randomUUID()), personId: ann, accountId: undefined },
            ...{ action: 'reminder-wanted-again', details: { request: undone } },
          },
        });
        expect(isUndone).toBe(true);
        const left = await database.db.select().from(table).where(eq(table.personId, ann));
        expect(left).toHaveLength(3);
        expect(left).toEqual(expect.arrayContaining(rows.slice(1)));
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

    it.each(['refuses', 'silent'] as const)(
      '[isolation-rule-7] keeps apart what a job left and a copy that is put there while it is away (%s)',
      async (state) => {
        await withDatabase(async (url) => {
          const line = new Line(url);
          const [direct, database] = [await open(url), await open(await line.start())];
          await seedPeople(direct, CONTRACT_PEOPLE);
          let goesAway = false;
          // A job that hears nothing from the database for 2 seconds is told to stop.
          const limits = { pollEveryMs: 20, beatEveryMs: 500, answerWithinMs: 400 };
          const it = guardedJobs(database, limits, () => {
            if (goesAway) line.become(state);
          });
          const { add, folders, logger, next } = it;
          // Not through the line, so that a test can look while the app cannot.
          const seen = guardedJobs(direct, limits);
          const endOf = async (id: string): Promise<string | undefined> => {
            await expect
              .poll(() => seen.stateOf(id, ann), { timeout: 20_000 })
              .toMatch(/done|failed/);
            return seen.stateOf(id, ann);
          };
          const runner = it.start();
          try {
            const [older, newest] = ['older', 'newest'].map((fingerprint) => ({
              ...recordOf(['alpha', 'bravo']),
              fingerprint,
            }));
            if (older === undefined || newest === undefined)
              throw new Error('Expected two records');
            next.push(older, newest);
            await add('job-1', ann);
            expect(await endOf('job-1')).toBe('done');
            goesAway = true;
            await add('job-2', ann);
            await expect.poll(() => folders.get(ann)).toBe(newest);
            await new Promise((resolve) => setTimeout(resolve, 3_500));
            expect(await seen.stateOf('job-2', ann)).toBe('running');
            folders.set(ann, older);
            goesAway = false;
            line.become('works');
            expect(await endOf('job-2')).toBe('done');
            expect((await seen.repository.load(ann))?.mark).toEqual({
              kind: 'left',
              fingerprint: 'newest',
            });

            await add('job-3', ann);
            expect(await endOf('job-3')).toBe('failed');
            expect(logger.entries.filter(({ level }) => level === 'error')).toMatchObject([
              { message: expect.stringContaining('another one than') as string },
            ]);
            folders.set(ann, newest);
            await add('job-4', ann);
            expect(await endOf('job-4')).toBe('done');
          } finally {
            await runner.stop();
            await Promise.all([database.close(), direct.close()]);
            await line.stop();
          }
        });
      },
    );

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
