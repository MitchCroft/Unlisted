import { randomUUID } from 'node:crypto';
import { chmodSync, cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  RecordCheck,
  RequestReadModel,
  RunRecords,
  asAccountId,
  asJobId,
  asPersonId,
  asRequestRef,
  type RebuildResult,
  type UpstreamRecord,
} from '@unlisted/core';
import {
  FakeClock,
  FakeJobRepository,
  FakeMailCheck,
  FakeFolderDetails,
  FakeOpenJobs,
  FakeRequestRepository,
  FakeTimers,
  NEVER_STOPS,
  peopleWhoAgreed,
  RecordingLogger,
  asUpstream,
  nobodyIsTold,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import { installUpstream, Person, type Broker, type Installation } from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { readUpstreamRecord } from './index.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// The app takes a record for an older copy when a request that a letter went for is not in it, went at
// another time, or has lost a line of its history. That is only right if the pinned release never does
// any of this itself (docs/research/upstream-findings.md, section 3).
const upstreamDirectory = liveUpstreamDirectory('the test of older copies', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.org',
  website: 'https://alpha.example.org',
};
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' };
const person = asPersonId('11111111-1111-4111-8111-111111111111');
const DAY = 86_400;

async function readRecordOf(zoe: Person): Promise<UpstreamRecord> {
  const record = await readUpstreamRecord(zoe.home);
  if (record === undefined) throw new Error('Expected a record');
  return record;
}

let upstream: Installation;
beforeAll(() => {
  if (upstreamDirectory !== undefined) upstream = installUpstream(upstreamDirectory);
});
afterAll(() => {
  if (upstreamDirectory !== undefined) upstream.remove();
});

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] a request that a letter went for (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('stays, whatever upstream does later, and each earlier copy is told from the newest', async (test) => {
      const zoe = await Person.create(upstream, test.onTestFinished, {
        brokers: [ALPHA, BRAVO],
      });
      const repository = new FakeRequestRepository();
      const model = new RequestReadModel({
        jobs: noJobsKnown,
        sendings: nothingInDoubt,
        gateway: { readRecord: () => readRecordOf(zoe) },
        repository,
        clock: new FakeClock(new Date()),
        logger: new RecordingLogger(),
      });
      const rebuild = (): Promise<RebuildResult> => model.rebuild(person);

      const [alpha, bravo] = await zoe.writeLetters();
      if (alpha === undefined || bravo === undefined) throw new Error('Expected two letters');
      const { ref } = alpha;
      const setup = (place: string) => () =>
        zoe.call('fdb_setup', { name: 'Zoë Newname', email: 'zoe@example.net', place });
      const reply = (text: string) => () => zoe.call('fdb_read_reply', { ref, text });
      const steps: readonly (readonly [string, () => unknown])[] = [
        ['the other is left out', () => zoe.call('fdb_skip_brokers', { text: BRAVO.name })],
        ['the letter went', () => zoe.call('fdb_mark_sent', { refs: ref })],
        ['they want an ID', reply('Please send a copy of your government-issued photo ID.')],
        ['the answer went', () => zoe.call('fdb_send')],
        ['they want their form', reply('Please use our online form to submit your request.')],
        ['the form was sent', () => zoe.call('fdb_mark_sent', { refs: ref })],
        ['the form failed', () => zoe.call('fdb_form_problem', { ref, reason: 'broken' })],
        ['they name another address', reply('Please send your request to dpo@alpha.example.org.')],
        ['the letter went again', () => zoe.call('fdb_mark_sent', { refs: ref })],
        [
          'the waiting time is over',
          () => {
            zoe.editState(({ requests }) => {
              const seconds = Math.floor(Date.now() / 1000) - DAY;
              Object.assign(requests[ref] ?? {}, { due_at: seconds });
            });
          },
        ],
        ['a reminder is written', () => zoe.call('fdb_chase')],
        ['the reminder went', () => zoe.call('fdb_send')],
        ['they say it is done', reply('We have deleted your personal information.')],
        ['the person moves to a place with a list of its own', setup('hong_kong')],
        ['the person moves to another', setup('uk')],
        ['upstream brings its list of brokers', () => zoe.call('fdb_import_brokers')],
        [
          'the person leaves the broker out',
          () => zoe.call('fdb_skip_brokers', { text: ALPHA.name }),
        ],
        [
          'and takes it in again',
          () => zoe.call('fdb_skip_brokers', { text: ALPHA.name, undo: 'yes' }),
        ],
      ];

      expect(await rebuild()).toMatchObject({ ok: true });
      const copies = [{ state: zoe.savedState, events: 0 }];
      for (const [name, step] of steps) {
        await step();
        expect(await rebuild(), name).toMatchObject({ ok: true });
        const { request } = (await repository.find(person, asRequestRef(ref))) ?? {};
        copies.push({ state: zoe.savedState, events: request?.log.length ?? 0 });
      }
      // The other request never went, so upstream took it off its list.
      expect((await repository.list(person)).requests).toMatchObject([{ ref }]);

      const events = copies.at(-1)?.events ?? 0;
      const older = copies.filter((copy) => copy.events < events);
      expect(older.length).toBeGreaterThan(8);
      for (const { state } of older) {
        writeFileSync(join(zoe.home, 'state.json'), state);
        expect(await rebuild()).toEqual({ ok: false, problem: 'older' });
      }
      writeFileSync(join(zoe.home, 'state.json'), copies.at(-1)?.state ?? '');
      expect(await rebuild()).toMatchObject({ ok: true });
    });
  },
);

describe.skipIf(upstreamDirectory === undefined)(
  '[isolation-rule-7] a folder that upstream really wrote (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('gets no job once an earlier copy is in its place, also where a rebuild sees no difference', async (test) => {
      const zoe = await Person.create(upstream, test.onTestFinished, {
        brokers: [ALPHA, BRAVO],
      });
      const [repository, logger] = [new FakeRequestRepository(), new RecordingLogger()];
      const runs = new RunRecords();
      const command = upstream.mcp;
      const gateway = new SubprocessUpstreamGateway({
        folders: { open: () => Promise.resolve(zoe.home) },
        client: new UpstreamMcpClient({ command, logger }),
        commands: NO_COMMANDS,
        inherited: { PATH: '/usr/bin:/bin' },
        runs,
        logger,
        mailCertificates: '/dev/null',
        mailServers: mailServersOnLoopback(),
        mailCheck: new FakeMailCheck(),
        people: peopleWhoAgreed(person),
        timers: new FakeTimers(),
      });
      const readModel = new RequestReadModel({
        jobs: noJobsKnown,
        sendings: nothingInDoubt,
        gateway,
        repository,
        clock: new FakeClock(new Date()),
        logger,
      });
      const check = new RecordCheck({
        gateway,
        repository,
        readModel,
        jobs: new FakeOpenJobs(),
        runs,
        folderDetails: new FakeFolderDetails(),
        holds: nobodyIsTold,
        clock: new FakeClock(),
        ids: { newId: randomUUID },
        logger,
      });
      let number = 0;
      const run = async (work: () => Promise<unknown>): Promise<string | undefined> => {
        number += 1;
        const { handlers, repository: queue } = check.guard(
          {
            act: {
              run: async () => {
                await work();
                await readModel.rebuild(person);
                return { outcome: 'done' };
              },
            },
          },
          new FakeJobRepository(),
        );
        const job = {
          id: asJobId(`job-${String(number)}`),
          personId: person,
          kind: 'act',
          state: 'running',
          arguments: {},
          requestedBy: undefined,
          createdAt: new Date(),
          startedAt: undefined,
          finishedAt: undefined,
          exitCode: undefined,
          failure: undefined,
        } as const;
        const hold = { stop: NEVER_STOPS, confirm: () => Promise.resolve(true) };
        const result = await handlers.act?.run(job, hold);
        const end = { state: 'done', exitCode: undefined, finishedAt: new Date() } as const;
        await queue.finish({ id: job.id, mark: 'mark' }, end);
        return result?.outcome;
      };
      /** What the gateway cannot ask for: letters to these two only, and to leave one out. */
      const call = (work: () => Promise<unknown>) => () =>
        asUpstream(runs, person, () => readRecordOf(zoe), work);
      const writeLetters = call(() => zoe.writeLetters());
      const admin = {
        accountId: asAccountId('0c6d3b1e-5f0a-4b7e-9d53-0000000000ad'),
        role: 'admin',
      } as const;
      const useWhatIsThere = async (): Promise<unknown> => {
        const seen = await check.look(admin, person);
        const shown = seen.ok && seen.problem !== undefined ? seen.fingerprint : undefined;
        return check.useWhatIsThere(admin, person, shown);
      };

      // Upstream wrote this record before the app knew of any job.
      expect(await run(writeLetters)).toBe('failed');
      expect(await useWhatIsThere()).toEqual({ ok: true });

      const names = async (): Promise<string[]> =>
        (await readRecordOf(zoe)).waiting.map(({ brokerName }) => brokerName);
      const copies: string[] = [];
      for (const work of [
        writeLetters,
        async () => {
          const { waiting } = await readRecordOf(zoe);
          const letter = waiting.find(({ brokerName }) => brokerName === ALPHA.name);
          if (letter === undefined) throw new Error('Expected a letter');
          await gateway.markSent(person, letter, NEVER_STOPS);
        },
        call(() => zoe.call('fdb_skip_brokers', { text: BRAVO.name })),
        () =>
          gateway.setProfile(
            person,
            { name: 'Zoë Newname', email: 'zoe@example.net', place: 'australia' },
            NEVER_STOPS,
          ),
      ]) {
        expect(await run(work)).toBe('done');
        copies.push(join(zoe.home, '..', `copy-${String(copies.length)}`));
        cpSync(zoe.home, copies.at(-1) ?? '', { recursive: true });
      }
      expect(await names()).toEqual([]);

      const putBack = (copy: string): void => {
        rmSync(zoe.home, { recursive: true });
        cpSync(copy, zoe.home, { recursive: true });
        // As the app does when it opens the folder. What is in it stays open to others.
        chmodSync(zoe.home, 0o700);
      };
      const files = (): unknown =>
        readdirSync(zoe.home, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map(({ parentPath, name }) => [name, readFileSync(join(parentPath, name), 'utf8')]);
      const rebuilt: unknown[] = [];
      const newest = copies.pop() ?? '';
      for (const copy of copies) {
        putBack(copy);
        const before = files();
        expect(await run(() => Promise.reject(new Error('It started')))).toBe('failed');
        expect(files()).toEqual(before);
        const result = await readModel.rebuild(person);
        rebuilt.push(result.ok ? 'ok' : result.problem);
      }
      // The last two differ only in who is left out, and in the person's details.
      expect(rebuilt).toEqual(['older', 'ok', 'ok']);
      putBack(newest);
      expect(await run(() => Promise.resolve())).toBe('done');

      putBack(copies[1] ?? '');
      expect(await run(() => Promise.resolve())).toBe('failed');
      expect(await useWhatIsThere()).toEqual({ ok: true });
      expect(await run(writeLetters)).toBe('done');
      // That is why nobody but an operator decides this: the company that was left out is back.
      expect(await names()).toEqual([BRAVO.name]);

      // Upstream leaves the record alone before its first call, between two and after the last one.
      for (const work of [
        () =>
          gateway.prepare(
            person,
            { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 3, forms: 2 },
            NEVER_STOPS,
          ),
        () => gateway.listForms(person, NEVER_STOPS),
        () => Promise.resolve(),
      ]) {
        expect(await run(work)).toBe('done');
      }
      expect(await names()).toHaveLength(4);
      expect(logger.contains('Zoë')).toBe(false);
    });
  },
);
