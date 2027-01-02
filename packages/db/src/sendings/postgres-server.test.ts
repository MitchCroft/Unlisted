import {
  MEANINGS,
  asAccountId,
  asAuditEntryId,
  asReplyId,
  type JobId,
  type MeaningWord,
  type ReplyId,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { createReplyRepository } from '../replies/index.js';
import { createRequestRepository } from '../requests/index.js';
import { changes, storedOf } from '../requests/request-repository-contract.js';
import { seedPeople } from '../requests/test-support.js';
import { APP } from '../test-support.js';
import { createSendingRepository } from './index.js';
import {
  FIRST,
  REMINDER,
  SENDING_PEOPLE,
  TO_SEND,
  VERSION,
  WAITING,
  ann,
  answeredEntry,
  approvalOf,
  approvedEntry,
  beginOf,
  endedWith,
  jobOf,
  says,
  send,
} from './sending-repository-contract.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

/** A new database with three processes on it, each with connections of its own, and letters that wait. */
async function withProcesses(
  run: (databases: readonly PostgresAppDatabase[]) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_sendings_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  // The app sets what it needs itself, whatever the server says.
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = 'repeatable read'`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const databases: PostgresAppDatabase[] = [];
  try {
    for (let number = 0; number < 3; number += 1) {
      databases.push(await preparePostgres(connectPostgres(url.href, new RecordingLogger()), APP));
    }
    const [first] = databases;
    if (first === undefined) throw new Error('No database');
    await seedPeople(first, SENDING_PEOPLE);
    await first.db.update(first.schema.person).set({ profileVersion: VERSION });
    await createRequestRepository(first).save(ann, '', changes({ waiting: WAITING }));
    await run(databases);
  } finally {
    await Promise.all(databases.map((database) => database.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

// These take a few seconds. The limit is for a machine that is busy with others.
const options = { timeout: 60_000 };

describe.skipIf(serverUrl === undefined)('[review-approve] real Postgres server', options, () => {
  it('lets one of many approvals count, begin once and be answered once at the same moment', async () => {
    await withProcesses(async (databases) => {
      const [first] = databases;
      if (first === undefined) throw new Error('No database');
      const requests = createRequestRepository(first);
      const jobs = createJobRepository(first);
      const each = [...databases, ...databases].map((database) =>
        createSendingRepository(database, APP.clock),
      );
      for (let round = 0; round < 15; round += 1) {
        const { lettersVersion } = await storedOf(requests, ann);
        const numbers = each.map((_, index) => round * 100 + index + 1);
        const approved = await Promise.all(
          each.map((sendings, index) => {
            const number = numbers[index] ?? 0;
            const approval = approvalOf(number, lettersVersion);
            return sendings.approve(approval, jobOf(number), approvedEntry());
          }),
        );
        const index = approved.findIndex(({ result }) => result === 'approved');
        const number = numbers[index] ?? 0;
        expect(approved.filter(({ result }) => result === 'approved')).toHaveLength(1);
        expect(approved.filter((_, other) => other !== index)).toEqual(
          Array.from({ length: 5 }, () => ({ result: 'on-their-way', sendId: send(number) })),
        );

        const claim = { mark: 'mark', startedAt: APP.clock.now(), except: [] };
        const { id } = jobOf(number);
        expect((await jobs.claimNext(claim))?.id).toBe(id);
        const [some] = each;
        if (some === undefined) throw new Error('No storage');
        const begin = await beginOf(some, number);
        const begun = await Promise.all(
          each.map((sendings) => sendings.begin(ann, send(number), begin)),
        );
        expect(begun.filter(Boolean)).toHaveLength(1);
        const end = {
          ...({ state: 'failed', failure: 'cut-off' } as const),
          exitCode: undefined,
          finishedAt: APP.clock.now(),
        };
        await jobs.finish({ id, mark: 'mark' }, end);

        // The person answers in two windows while the lost process comes back with its result. One of them has
        // the list, and the other one an older page with a question for each letter.
        const { letters, said, ...rest } = says('did-not-go', TO_SEND.slice(1), number);
        const list = { ...rest, about: { went: [], 'did-not-go': letters, 'cannot-tell': [] } };
        const note = answeredEntry('did-not-go');
        const answers = await Promise.all([
          ...each.slice(0, 3).map((sendings, window) => {
            const job = jobOf(number + 50 + window);
            return window === round % 3
              ? sendings.answer(ann, { ...rest, letters, said }, job, note)
              : sendings.answerList(ann, list, job, [note]);
          }),
          each[3]?.end(ann, send(number), endedWith([[FIRST, 'went']]), []),
          each[4]?.end(ann, send(number), endedWith([[FIRST, 'went']]), []),
        ]);
        expect(answers.slice(3)).toEqual([true, true]);
        expect(answers.filter((answer) => answer === 'answered').length).toBeLessThan(2);
        const { sent } = await storedOf(requests, ann);
        expect(sent).toHaveLength(round + 1);
        expect(await each[0]?.listInDoubt(ann)).toEqual([]);
      }
    });
  });

  it('takes one of several answers to what counts at the same moment, and all of that one', async () => {
    await withProcesses(async (databases) => {
      const [first] = databases;
      if (first === undefined) throw new Error('No database');
      const requests = createRequestRepository(first);
      const jobs = createJobRepository(first);
      const each = [...databases, ...databases].map((database) =>
        createSendingRepository(database, APP.clock),
      );
      const [some] = each;
      if (some === undefined) throw new Error('No storage');
      const { lettersVersion } = await storedOf(requests, ann);
      const approval = approvalOf(1, lettersVersion);
      expect(await some.approve(approval, jobOf(1), approvedEntry())).toMatchObject({
        result: 'approved',
      });
      const claim = { mark: 'mark', startedAt: APP.clock.now(), except: [] };
      await jobs.claimNext(claim);
      expect(await some.begin(ann, send(1), await beginOf(some, 1))).toBe(true);
      const end = {
        ...({ state: 'failed', failure: 'cut-off' } as const),
        ...{ exitCode: undefined, finishedAt: APP.clock.now() },
      };
      await jobs.finish({ id: jobOf(1).id, mark: 'mark' }, end);
      const { letters, said: _, ...rest } = says('cannot-tell', TO_SEND);
      const unsure = { went: [], 'did-not-go': [], 'cannot-tell': letters };
      const note = answeredEntry('cannot-tell');
      expect(await some.answerList(ann, { ...rest, about: unsure }, jobOf(2), [note])).toBe(
        'answered',
      );

      // Each window counts one letter more as sent than the one before.
      const answers = await Promise.all(
        each.map((sendings, window) => {
          const count = window % (letters.length + 1);
          const about = {
            'send-again': letters.slice(count),
            'count-as-sent': letters.slice(0, count),
          };
          return sendings.answerList(ann, { ...rest, about }, jobOf(50 + window), [
            answeredEntry('send-again'),
          ]);
        }),
      );
      expect(answers.filter((answer) => answer === 'answered')).toHaveLength(1);
      expect(answers.filter((answer) => answer === 'look-again')).toHaveLength(each.length - 1);
      const window = answers.indexOf('answered');
      const count = window % (letters.length + 1);
      const last = await some.findLast(ann);
      expect(last?.letters.slice(0, letters.length).map(({ said }) => said)).toEqual(
        letters.map((_letter, at) => (at < count ? 'count-as-sent' : 'send-again')),
      );
      expect((await storedOf(requests, ann)).sent).toHaveLength(count);
      const found = await Promise.all(each.map((_each, at) => jobs.find(ann, jobOf(50 + at).id)));
      expect(found.map((job) => job !== undefined)).toEqual(
        each.map((_each, at) => at === window && count > 0),
      );
    });
  });

  it('never approves a letter while somebody marks it as sent by hand at the same moment', async () => {
    await withProcesses(async (databases) => {
      const [first, second, third] = databases.map((database) => ({
        requests: createRequestRepository(database),
        jobs: createJobRepository(database),
        sendings: createSendingRepository(database, APP.clock),
      }));
      if (!first || !second || !third) throw new Error('No database');
      const [now, seen] = [APP.clock.now(), new Set<string>()];
      const orders = ['approved on-their-way', 'still-telling queued'];
      const cutOff = { state: 'failed', failure: 'cut-off', exitCode: undefined } as const;
      const claim = async () => {
        const job = await first.jobs.claimNext({ mark: 'mark', startedAt: now, except: [] });
        if (job === undefined) throw new Error('No job waits');
        return { id: job.id, mark: 'mark' };
      };
      const about = { action: 'mark-sent', letters: [FIRST.ref] } as const;
      let undoneShown: readonly JobId[] = [];
      for (let round = 0; round < 40; round += 1) {
        const { lettersVersion } = await storedOf(first.requests, ann);
        const number = round * 10 + 1;
        const press = (at: number, mayArriveTwice = [FIRST]) =>
          second.sendings.approve(approvalOf(at, lettersVersion), jobOf(at), approvedEntry(), {
            ...{ mayArriveTwice, undoneShown },
          });
        // On some machines the same one always comes first. So in half of the rounds one of them starts later.
        const later = (isLate: boolean) =>
          new Promise((resolve) => setTimeout(resolve, isLate ? 50 : 0));
        const [pressed, acted] = await Promise.all([
          later(round % 4 === 1).then(() => press(number)),
          later(round % 4 === 3).then(() => third.sendings.act(ann, about, jobOf(number + 1))),
        ]);
        const both = `${pressed.result} ${typeof acted === 'string' ? acted : acted.result}`;
        expect(orders).toContain(both);
        seen.add(both);
        const start = await claim();
        if (acted !== 'queued') {
          await first.jobs.finish(start, { ...cutOff, finishedAt: now });
          continue;
        }
        // The job ends while somebody presses "Send" on a page that knows nothing of it.
        const [late, ended] = await Promise.all([
          press(number + 2, []),
          first.jobs.finish(start, { ...cutOff, finishedAt: now }),
        ]);
        expect(ended).toBe(true);
        expect(['still-telling', 'look-again']).toContain(late.result);
        seen.add(late.result);
        undoneShown = [...undoneShown, start.id];
      }
      expect([...seen]).toEqual(expect.arrayContaining(orders));
    });
  });

  it('[reply-classes] counts one of several meanings at the same moment, and never beside a send that begins', async () => {
    await withProcesses(async (databases) => {
      const [first] = databases;
      if (first === undefined) throw new Error('No database');
      const [requests, replies, jobs] = [
        createRequestRepository(first),
        createReplyRepository(first),
        createJobRepository(first),
      ];
      const each = [...databases, ...databases].map((database) =>
        createSendingRepository(database, APP.clock),
      );
      const [some] = each;
      if (some === undefined) throw new Error('No storage');
      const now = APP.clock.now();
      const add = (id: ReplyId, kind: string) =>
        replies.add(ann, [
          {
            mailId: `<${id}@example.org>`,
            reply: {
              id,
              ref: REMINDER.ref,
              kind,
              receivedAt: now,
              storedAt: now,
              content: undefined,
            },
          },
        ]);
      let ids = 0;
      const idOf = (kind: string): string =>
        `${kind}-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`;
      const press = async (meaning: MeaningWord, replyId: ReplyId, sendings = some) => {
        const { lettersVersion: listVersion } = await storedOf(requests, ann);
        const seen = { meaning: undefined, text: undefined, listVersion };
        return () =>
          sendings.sayMeaning(
            ann,
            { ...{ replyId, ref: REMINDER.ref, meaning, at: now }, by: asAccountId('owner'), seen },
            {
              id: asAuditEntryId(idOf('00000007')),
              ...{ personId: ann, accountId: undefined, action: 'answer-meaning-said' },
              details: { request: REMINDER.ref, before: 'nobody-said', now: meaning },
            },
          );
      };
      const outcomes = new Set<string>();
      for (let round = 0; round < 15; round += 1) {
        // Everybody has the same page, and says something else.
        const one = asReplyId(idOf('00000006'));
        await add(one, 'unclear');
        const words = [...MEANINGS, 'refused', 'deleted'] as const;
        const presses = await Promise.all(words.map((word, at) => press(word, one, each[at])));
        const results = await Promise.all(presses.map((say) => say()));
        expect(results.filter((result) => result === 'said')).toHaveLength(1);
        const counts = words[results.indexOf('said')];
        expect((await replies.find(ann, one))?.said).toMatchObject({ meaning: counts });

        // A newer answer that is clear comes at the moment of the press.
        const two = asReplyId(idOf('00000006'));
        await add(two, 'unclear');
        const late = await press('deleted', two);
        const [result] = await Promise.all([late(), add(asReplyId(idOf('00000006')), 'done')]);
        outcomes.add(result);
        expect(await some.isStillSaid(ann, two, 'deleted')).toBe(false);
        expect((await requests.listKeptBack(ann)).requests.size).toBe(0);

        // The job for an approval starts at the moment of the press. It finds the approval ended, or nothing was
        // said: it never leaves letters out while somebody ends it.
        const early = asReplyId(idOf('00000006'));
        await add(early, 'unclear');
        const before = 1000 + round;
        const list = (await storedOf(requests, ann)).lettersVersion;
        await some.approve(approvalOf(before, list), jobOf(before), approvedEntry());
        const sayEarly = await press('refused', early, each[1]);
        const start = async () => {
          const job = await jobs.claimNext({ mark: 'mark', startedAt: now, except: [] });
          return job && (await some.findByJob(ann, job.id));
        };
        const [found, whatCame] = await Promise.all([start(), sayEarly()]);
        // While somebody decides, no job of this person is taken up.
        const started = found ?? (await start());
        outcomes.add(`starts: ${String(found !== undefined)}, ${whatCame}`);
        expect([whatCame, started?.ended?.stopped]).toEqual(
          whatCame === 'said' ? ['said', 'answer-said'] : ['on-their-way', undefined],
        );
        if (whatCame !== 'said') await some.end(ann, send(before), endedWith([]), []);
        await jobs.finish(
          { id: jobOf(before).id, mark: 'mark' },
          { state: 'done', exitCode: 0, finishedAt: now },
        );
        await add(asReplyId(idOf('00000006')), 'done');

        // The job begins to send at the moment of the press. It runs, so whoever is first, nothing is ended.
        const three = asReplyId(idOf('00000006'));
        await add(three, 'unclear');
        const number = round + 1;
        const { lettersVersion } = await storedOf(requests, ann);
        const approval = approvalOf(number, lettersVersion);
        expect(await some.approve(approval, jobOf(number), approvedEntry())).toMatchObject({
          result: 'approved',
        });
        await jobs.claimNext({ mark: 'mark', startedAt: now, except: [] });
        const begin = await beginOf(some, number);
        const say = await press('deleted', three, each[1]);
        const [hasBegun, said] = await Promise.all([some.begin(ann, send(number), begin), say()]);
        expect([hasBegun, said]).toEqual([true, 'on-their-way']);
        await some.end(ann, send(number), endedWith([]), []);
        await jobs.finish(
          { id: jobOf(number).id, mark: 'mark' },
          { state: 'done', exitCode: 0, finishedAt: now },
        );
        // Ends what was said for the next round.
        await add(asReplyId(idOf('00000006')), 'done');
      }
      expect([...outcomes].every((each) => /^(said|newer-answer|starts: )/.test(each))).toBe(true);
    });
  });
});
