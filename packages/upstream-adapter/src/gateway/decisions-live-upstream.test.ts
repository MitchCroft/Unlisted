import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  asRequestRef,
  type Logger,
  type UpstreamGateway,
  type UpstreamRecord,
  type WaitingLetter,
} from '@unlisted/core';
import { NEVER_STOPS, RecordingLogger, RecordingRuns } from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient, upstreamMcpCommand, type CallOptions } from '../mcp/index.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { BROKER_WRITES } from './gateway-contract.js';

// What the shared suite cannot show about writing letters and deciding about them: which servers
// upstream asks, that its record is the one its own commands write, and what happens when its list
// changes or a job is stopped halfway (docs/research/upstream-findings.md, section 5).
const upstreamDirectory = liveUpstreamDirectory('the test of decisions about letters', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.org',
  website: 'https://alpha.example.org',
};
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' };

const DECISIONS = ['setAside', 'markSent'] as const;
/** What a person types for the same decision. */
const COMMANDS = { setAside: 'skip', markSent: 'sent' } as const;

/** Writes down what upstream asks the system for: every server, and every other program. */
const watching = (log: string): string => `
import sys

log = open(${JSON.stringify(log)}, 'a', buffering=1)

def watch(event, args):
    if event in ('socket.getaddrinfo', 'socket.gethostbyname'):
        log.write('server ' + str(args[0]) + '\\n')
    elif event in ('socket.connect', 'socket.sendto', 'socket.sendmsg'):
        log.write('address ' + str(args[1]) + '\\n')
    elif event in ('subprocess.Popen', 'os.system', 'os.exec', 'os.posix_spawn', 'webbrowser.open'):
        log.write('program ' + str(args[0]) + '\\n')

sys.addaudithook(watch)
`;

/** A disk without room: the state is written beside the old one and then moved over it. */
const DISK_FULL = `
import errno, os

def replace(*_, **__):
    raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), 'marker')

os.replace = replace
`;

/** The registry takes the question and never answers. */
const SILENT_REGISTRY = `
import time, urllib.request

urllib.request.urlopen = lambda *_, **__: time.sleep(600)
`;

/** The person's record with the folder and the times left out, which are never the same twice. */
function comparable({ home, savedState }: Person): unknown {
  return JSON.parse(savedState.replaceAll(home, 'HOME'), (_key, value: unknown) =>
    typeof value === 'number' && value > 1_000_000_000 ? 'a time' : value,
  );
}

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[review-approve] decisions on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: 120_000 },
    () => {
      let upstream: Installation;
      let onFullDisk: Installation;
      let withoutRegistry: Installation;
      let watched: Installation;
      let logs: string;

      beforeAll(() => {
        const directory = upstreamDirectory ?? '';
        logs = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-watch-')));
        upstream = installUpstream(directory);
        onFullDisk = installUpstream(directory, DISK_FULL);
        withoutRegistry = installUpstream(directory, SILENT_REGISTRY);
        watched = installUpstream(directory, watching(join(logs, 'asked')));
      });
      afterAll(() => {
        for (const { remove } of [upstream, onFullDisk, withoutRegistry, watched]) remove();
        rmSync(logs, { recursive: true });
      });

      /** `onCall` is told about each call to upstream just after it began, and can end it earlier. */
      function gatewayFor(
        { home }: Person,
        { python } = upstream,
        onCall: (tool: string) => void = () => undefined,
        { logger = new RecordingLogger(), ...limit }: CallOptions & { logger?: Logger } = {},
      ): UpstreamGateway {
        const client = new UpstreamMcpClient({
          command: upstreamMcpCommand(python),
          logger,
        });
        return new SubprocessUpstreamGateway({
          folders: { open: () => Promise.resolve(home) },
          client: {
            withSession: (job, work, stop) =>
              client.withSession(
                job,
                (session) =>
                  work({
                    listTools: () => session.listTools(),
                    callTool: (tool, args, options) => {
                      const answer = session.callTool(tool, args, { ...options, ...limit });
                      onCall(tool);
                      return answer;
                    },
                  }),
                stop,
              ),
          },
          inherited: { PATH: '/usr/bin:/bin' },
          runs: new RecordingRuns(),
        });
      }

      /** The next call finds a new list. */
      const outdate = (zoe: Person): void => {
        zoe.editState((state) => Object.assign(state, { lists: 'of an older version' }));
      };

      /** The person's list is from before anybody knew that these addresses are not read. */
      function useDeadAddresses(zoe: Person): void {
        const data = join(upstreamDirectory ?? '', 'fuck_data_brokers/data/more_brokers.json');
        const { dead } = JSON.parse(readFileSync(data, 'utf8')) as { dead: Record<string, string> };
        zoe.editState((state) => {
          for (const { broker } of Object.values(state.requests)) {
            Object.assign(state.brokers[String(broker)] ?? {}, { email: Object.keys(dead)[0] });
          }
        });
      }

      /** A first letter that waits, and an answer to another broker. */
      async function answerAndLetter(
        zoe: Person,
      ): Promise<[answer: WaitingLetter, letter: WaitingLetter, UpstreamRecord]> {
        const [asked] = await zoe.writeLetters();
        if (asked === undefined) throw new Error('Expected letters');
        await zoe.receiveIdDemand(asked);
        const record = await gatewayFor(zoe).readRecord(person);
        const [answer, letter] = record.waiting;
        if (answer?.followUp === undefined || letter === undefined) throw new Error('Expected 2');
        return [answer, letter, record];
      }

      it('[upstream-contract] nothing here asks a mail server or the site of a broker, only the public registry', async (test) => {
        const zoe = await Person.create(upstream.python, test.onTestFinished, { brokers: [ALPHA] });
        // Settings that a person could have made with upstream's own menu.
        const server = { server: 'mail.example.org', security: 'ssl' };
        const settings = {
          email: 'zoe@example.org',
          transport: 'smtp',
          SMTP: server,
          IMAP: server,
        };
        writeFileSync(join(zoe.home, 'mail.json'), JSON.stringify(settings));
        const gateway = gatewayFor(zoe, watched);
        const all = { brokers: 'all', letters: 3, forms: 2 } as const;
        await gateway.prepare(person, all, NEVER_STOPS);
        const [first, second] = (await gateway.readRecord(person)).waiting;
        if (first === undefined || second === undefined) throw new Error('Expected letters');
        outdate(zoe);
        await gateway.setAside(person, first, NEVER_STOPS);
        outdate(zoe);
        await gateway.markSent(person, second, NEVER_STOPS);
        outdate(zoe);
        const [form] = await gateway.listForms(person, NEVER_STOPS);
        if (form === undefined) throw new Error('Expected a form');
        for (const problem of ['broken', 'try-again', 'demands-id'] as const) {
          await gateway.reportForm(person, form.ref, problem, NEVER_STOPS);
        }
        const { ref } = second;
        for (const text of Object.values(BROKER_WRITES)) {
          await gateway.addReply(person, { ref, text }, NEVER_STOPS);
        }
        await gateway.addReply(person, { text: 'We deleted it.' }, NEVER_STOPS);

        const asked = readFileSync(join(logs, 'asked'), 'utf8').trim().split('\n');
        expect(new Set(asked)).toEqual(new Set(['server cppa.ca.gov']));
        expect(asked.length).toBeGreaterThanOrEqual(4);
        expect(zoe.delivered).toEqual([]);
      });

      it.for(
        DECISIONS.flatMap((decide) =>
          (['a first letter', 'a follow-up'] as const).map((what) => [decide, what] as const),
        ),
      )(
        '%s of %s leaves the record that upstream’s own command writes',
        async ([decide, what], test) => {
          const zoe = await Person.create(upstream.python, test.onTestFinished, {
            brokers: [ALPHA, BRAVO],
          });
          const byHand = await Person.create(upstream.python, test.onTestFinished);
          const [answer, first] = await answerAndLetter(zoe);
          const letter = what === 'a follow-up' ? answer : first;
          cpSync(zoe.home, byHand.home, { recursive: true, force: true });
          byHand.editState(() => undefined);
          writeFileSync(
            join(byHand.home, 'state.json'),
            zoe.savedState.replaceAll(zoe.home, byHand.home),
          );
          const before = comparable(zoe);
          expect(comparable(byHand)).toEqual(before);

          await gatewayFor(zoe)[decide](person, letter, NEVER_STOPS);
          const name = [letter.ref, ...(letter.followUp === undefined ? [] : [letter.followUp])];
          const { code } = await byHand.command(COMMANDS[decide], name.join(':'));

          expect(code).toBe(0);
          expect(comparable(zoe)).not.toEqual(before);
          expect(comparable(zoe)).toEqual(comparable(byHand));
        },
      );

      it.for(DECISIONS)(
        '%s that finds no room on the disk says so, and changes nothing',
        async (decide, test) => {
          const zoe = await Person.create(upstream.python, test.onTestFinished, {
            brokers: [ALPHA],
          });
          await zoe.writeLetters();
          const [letter] = (await gatewayFor(zoe).readRecord(person)).waiting;
          if (letter === undefined) throw new Error('Expected a letter');
          const before = zoe.savedState;
          await expect(
            gatewayFor(zoe, onFullDisk)[decide](person, letter, NEVER_STOPS),
          ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'disk' });
          expect(zoe.savedState).toBe(before);
        },
      );

      it.for(DECISIONS.flatMap((decide) => [0, 40, 80].map((wait) => [decide, wait] as const)))(
        '%s that is stopped %s ms after it was asked for is done or not done, and never half',
        async ([decide, wait], test) => {
          const zoe = await Person.create(upstream.python, test.onTestFinished, {
            brokers: [ALPHA, BRAVO],
          });
          const [answer, letter, before] = await answerAndLetter(zoe);
          const controller = new AbortController();
          const gateway = gatewayFor(zoe, upstream, (tool) => {
            if (tool === 'fdb_status') return;
            setTimeout(() => {
              controller.abort();
            }, wait);
          });
          const stopped = await gateway[decide](person, letter, controller.signal).then(
            () => undefined,
            (error: unknown) => error,
          );
          if (stopped !== undefined) {
            expect(stopped).toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
          }

          const after = await gateway.readRecord(person);
          const isDone = !after.waiting.some(({ ref }) => ref === letter.ref);
          if (isDone) expect(after.waiting).toEqual([answer]);
          else expect(after).toEqual(before);
          // Asked for again, it is done now or was done before.
          const again = gatewayFor(zoe)[decide](person, letter, NEVER_STOPS);
          if (isDone) await expect(again).rejects.toMatchObject({ problem: 'refused' });
          else await again;
          await zoe.call('fdb_send', { accept_warning: 'yes' });
          expect(zoe.delivered).toEqual([answer.to]);
        },
      );

      /** What the list said when the letter or form was written, and what it says since the upgrade. */
      const NEW_LISTS = [
        ['another address', { from: 'letter', before: 'privacy@old.example.org', to: 'letter' }],
        ['only a form', { from: 'form', before: 'privacy@old.example.org', to: 'form' }],
        ['an address in place of the form', { from: 'letter', before: '', to: 'letter' }],
      ] as const;
      it.for(
        NEW_LISTS.flatMap(([gives, how]) =>
          DECISIONS.map((decide) => [decide, gives, how] as const),
        ),
      )(
        '%s is refused, and nothing is lost, when the new list gives %s',
        async ([decide, , { from, before, to }], test) => {
          const zoe = await Person.create(upstream.python, test.onTestFinished);
          const gateway = gatewayFor(zoe);
          const count = from === 'form' ? { letters: 0, forms: 1 } : { letters: 1, forms: 0 };
          await gateway.prepare(person, { brokers: 'all', ...count }, NEVER_STOPS);
          // One that the list of the pinned release has, as an older list had it.
          const [listed] = (await gateway.readRecord(person)).requests;
          if (listed === undefined) throw new Error('Expected a request');
          zoe.editState(({ requests, brokers }) => {
            Reflect.deleteProperty(requests, listed.ref);
            Object.assign(brokers[listed.brokerKey] ?? {}, { email: before });
          });
          const one = { limit: '1', match: listed.brokerName };
          await zoe.call(before === '' ? 'fdb_forms' : 'fdb_write_letters', one);
          const { requests, waiting } = await gateway.readRecord(person);
          const [request] = requests;
          if (request === undefined) throw new Error('Expected a request');
          const { ref, formText = '' } = request;
          const shown = waiting[0] ?? { ref, formText };
          expect('formText' in shown).toBe(before === '');
          outdate(zoe);

          await expect(gateway[decide](person, shown, NEVER_STOPS)).rejects.toMatchObject({
            name: 'UpstreamError',
            problem: 'refused',
          });

          const after = await gateway.readRecord(person);
          const { sentAt, state, via } = after.requests[0] ?? {};
          expect({ ref: after.requests[0]?.ref, sentAt, state }).toEqual({ ref, state: 'draft' });
          expect(via).toBe(to === 'form' ? 'form' : 'email');
          const stillWaits = after.waiting[0] ?? {
            ref,
            formText: after.requests[0]?.formText ?? '',
          };
          expect('formText' in stillWaits).toBe(to === 'form');
          expect(stillWaits).not.toEqual(shown);
          // Once the person has seen that, it can be done.
          await gateway[decide](person, stillWaits, NEVER_STOPS);
          expect((await gateway.readRecord(person)).waiting).toEqual([]);
          expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
        },
      );

      it.for([...DECISIONS, 'prepare'] as const)(
        '%s says so when the public registry does not answer, and changes nothing',
        async (method, test) => {
          const zoe = await Person.create(upstream.python, test.onTestFinished, {
            brokers: [ALPHA],
          });
          await gatewayFor(zoe).prepare(
            person,
            { brokers: 'all', letters: 1, forms: 0 },
            NEVER_STOPS,
          );
          const [letter] = (await gatewayFor(zoe).readRecord(person)).waiting;
          if (letter === undefined) throw new Error('Expected a letter');
          const act = (gateway: UpstreamGateway): Promise<unknown> =>
            method === 'prepare'
              ? gateway.prepare(person, { brokers: 'all', letters: 1, forms: 0 }, NEVER_STOPS)
              : gateway[method](person, letter, NEVER_STOPS);
          outdate(zoe);
          const before = zoe.savedState;

          await expect(
            act(gatewayFor(zoe, withoutRegistry, undefined, { timeoutMs: 3_000 })),
          ).rejects.toMatchObject({
            name: 'UpstreamError',
            problem: 'not-finished',
            message: expect.stringContaining('cppa.ca.gov') as string,
          });
          expect(zoe.savedState).toBe(before);
          // It works once the registry answers, or says that it cannot be reached.
          await act(gatewayFor(zoe));
          expect(zoe.savedState).not.toBe(before);
        },
      );

      it('a letter that upstream’s new list sends on in the same call is not lost to a reply, and can be marked as sent', async (test) => {
        const zoe = await Person.create(upstream.python, test.onTestFinished);
        const gateway = gatewayFor(zoe);
        await gateway.prepare(person, { brokers: 'all', letters: 1, forms: 0 }, NEVER_STOPS);
        useDeadAddresses(zoe);
        const [letter] = (await gateway.readRecord(person)).waiting;
        if (letter === undefined) throw new Error('Expected a letter');
        await gateway.markSent(person, letter, NEVER_STOPS);
        outdate(zoe);
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
        // Asked for again, because the app does not know that it was done before the upgrade.
        await expect(gateway.markSent(person, letter, NEVER_STOPS)).rejects.toMatchObject({
          problem: 'refused',
        });

        const text = BROKER_WRITES['says it is deleted'];
        expect(await gateway.addReply(person, { ref: letter.ref, text }, NEVER_STOPS)).toEqual({
          recorded: false,
          because: 'still-waits',
          ref: letter.ref,
        });

        // The same letter waits to go to the address of the new list, and the answer above is still no.
        const { waiting } = await gateway.readRecord(person);
        const [again] = waiting;
        if (again === undefined) throw new Error('Expected it again');
        expect(waiting).toEqual([{ ...letter, to: again.to }]);
        expect(again.to).not.toBe(letter.to);
        for (const [decide, shown] of [
          ['markSent', letter],
          ['setAside', letter],
          ['setAside', again],
        ] as const) {
          await expect(gateway[decide](person, shown, NEVER_STOPS)).rejects.toMatchObject({
            problem: 'refused',
          });
        }
        expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
        await gateway.markSent(person, again, NEVER_STOPS);
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual([]);
        expect(existsSync(join(zoe.home, 'mail.json'))).toBe(false);
      });

      it('[logging] a decision that was not carried out leaves one entry, which says why and names nobody', async (test) => {
        const marked = { name: 'Marker Broker', email: 'marker@marker.example.org' };
        const zoe = await Person.create(upstream.python, test.onTestFinished, {
          brokers: [marked],
          profile: { name: 'Marker Person' },
        });
        await zoe.writeLetters();
        const logger = new RecordingLogger();
        const gateway = gatewayFor(zoe, upstream, undefined, { logger });
        const [letter] = (await gateway.readRecord(person)).waiting;
        if (letter === undefined) throw new Error('Expected a letter');
        const { ref } = letter;
        const seen = { ...letter, text: 'Marker of an old text' };
        const unknown = asRequestRef('req-00000000');
        const FAILS: readonly (readonly [() => Promise<unknown>, reason: string])[] = [
          [() => gateway.markSent(person, seen, NEVER_STOPS), 'is not what the person was shown'],
          [() => gateway.setAside(person, seen, NEVER_STOPS), 'is not what the person was shown'],
          [
            () => gateway.markSent(person, { ref: unknown, formText: 'Marker' }, NEVER_STOPS),
            'no such request',
          ],
          [() => gateway.reportForm(person, ref, 'broken', NEVER_STOPS), 'no form waits'],
          [
            () => gateway.addReply(person, { ref: unknown, text: 'Marker' }, NEVER_STOPS),
            'no such request',
          ],
        ];
        for (const [attempt, reason] of FAILS) {
          logger.entries.length = 0;
          await expect(attempt()).rejects.toMatchObject({ problem: 'refused' });
          expect(logger.entries.filter(({ level }) => level !== 'info')).toEqual([
            {
              level: 'warn',
              message: 'Upstream job failed',
              fields: {
                failure: 'refused',
                reason: expect.stringMatching(`^Not done: .*${reason}`) as string,
              },
            },
          ]);
          const text = JSON.stringify(logger.entries);
          expect(text).not.toMatch(/marker/i);
          for (const personal of [zoe.home, ref, unknown, 'example.org']) {
            expect(text).not.toContain(personal);
          }
        }
      });

      it('a form in place of a letter that bounced can be submitted, and not left out', async (test) => {
        const zoe = await Person.create(upstream.python, test.onTestFinished, { brokers: [ALPHA] });
        await zoe.replaceSmtp({ refuseRecipientsContaining: ALPHA.email });
        await zoe.writeLetters();
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        const gateway = gatewayFor(zoe);
        const [request] = (await gateway.readRecord(person)).requests;
        if (request?.formText === undefined) throw new Error('Expected a form');
        const { ref, formText } = request;
        expect(request).toMatchObject({ state: 'form', bouncedTo: ALPHA.email });
        expect(request.sentAt).toBeUndefined();

        await expect(
          gateway.setAside(person, { ref, formText }, NEVER_STOPS),
        ).rejects.toMatchObject({
          problem: 'refused',
          message: expect.stringContaining('a form that it wrote') as string,
        });
        expect(await zoe.call('fdb_skip_brokers', { text: ref })).toEqual({ set_aside: [] });
        expect((await gateway.readRecord(person)).requests).toEqual([request]);

        await gateway.markSent(person, { ref, formText }, NEVER_STOPS);
        expect((await gateway.readRecord(person)).requests).toMatchObject([
          { ref, state: 'sent', via: 'form' },
        ]);
      });

      it('[upstream-contract] upstream has no way to leave out a form that the broker asked for, or that a reminder became', async (test) => {
        const zoe = await Person.create(upstream.python, test.onTestFinished);
        await zoe.call('fdb_import_brokers');
        const { forms } = (await zoe.call('fdb_forms', { limit: '1' })) as { forms: Letter[] };
        const [letter] = await zoe.writeLetters({ limit: '1' });
        const [form] = forms;
        if (form === undefined || letter === undefined) throw new Error('Expected both');
        await zoe.call('fdb_mark_sent', { refs: `${form.ref},${letter.ref}` });
        const text = 'Please use our online form to submit your request.';
        await zoe.call('fdb_read_reply', { ref: letter.ref, text });
        zoe.editState(({ requests }) => {
          Object.assign(requests[form.ref] ?? {}, { sent_at: 1, due_at: 2 });
        });
        await zoe.call('fdb_chase');
        expect(await zoe.states([form, letter])).toEqual(['form', 'form']);

        const before = zoe.savedState;
        for (const { ref } of [form, letter]) {
          expect(await zoe.call('fdb_skip_brokers', { text: ref })).toEqual({ set_aside: [] });
        }
        expect(zoe.savedState).toBe(before);
      });

      // What the gateway has to look out for. If one of these changes, it can become simpler.
      it('[upstream-contract] upstream itself goes by a part of a name, by a reference alone, and by any reply', async (test) => {
        const zoe = await Person.create(upstream.python, test.onTestFinished, {
          brokers: [ALPHA, BRAVO],
        });
        const [answer, letter] = await answerAndLetter(zoe);
        // Its first letter went, so this can only mean the answer.
        expect(await zoe.call('fdb_mark_sent', { refs: answer.ref })).toEqual({
          marked_sent: [`${answer.ref} (answer-wants_id)`],
        });
        expect(await zoe.call('fdb_skip_brokers', { text: 'synthetic' })).toEqual({
          brokers: [ALPHA.name, BRAVO.name],
          skipped_now: true,
        });
        expect(await zoe.refusal('fdb_mark_sent', { refs: letter.ref })).toContain(
          'No request with reference',
        );
        // Only the name takes that back, for every broker that has it, and the letter is a new one.
        expect(await zoe.call('fdb_skip_brokers', { text: letter.ref, undo: 'yes' })).toMatchObject(
          {
            brokers: [],
          },
        );
        expect(await zoe.writeLetters()).toEqual([]);
        expect(await zoe.call('fdb_skip_brokers', { text: 'synthetic', undo: 'yes' })).toEqual({
          brokers: [ALPHA.name, BRAVO.name],
          skipped_now: false,
        });
        const [anew, ...more] = await zoe.writeLetters();
        expect(more).toEqual([]);
        expect(anew?.to).toBe(letter.to);
        expect(anew?.ref).not.toBe(letter.ref);

        const other = await Person.create(upstream.python, test.onTestFinished);
        await other.call('fdb_import_brokers');
        const [went] = await other.writeLetters({ limit: '1' });
        if (went === undefined) throw new Error('Expected a letter');
        await other.call('fdb_mark_sent', { refs: went.ref });
        useDeadAddresses(other);
        outdate(other);
        const text = BROKER_WRITES['says it is deleted'];
        const reply = await other.call('fdb_read_reply', { ref: went.ref, text });
        expect(reply).toMatchObject({ kind: 'done' });
        const { log, state } = await other.request(went);
        expect(state).toBe('done');
        expect(log.join()).toMatch(/ready to go there.*Sent\./);
      });

      it('[upstream-contract] upstream itself writes a form with every list of them, and a record for somebody without details', async (test) => {
        const zoe = await Person.create(upstream.python, test.onTestFinished);
        await zoe.call('fdb_import_brokers');
        const listForms = async (args: Record<string, string>): Promise<number> =>
          ((await zoe.call('fdb_forms', args)) as { forms: unknown[] }).forms.length;
        expect(await listForms({ limit: '1' })).toBe(1);
        expect(await listForms({ limit: '1' })).toBe(2);
        expect(await zoe.refusal('fdb_forms', { limit: '0' })).toContain('from 1 to 500');
        const before = zoe.savedState;
        expect(await listForms({ limit: '1', match: '\u0007' })).toBe(2);
        expect(zoe.savedState).toBe(before);

        rmSync(join(zoe.home, 'state.json'));
        rmSync(join(zoe.home, 'state.bak'));
        await zoe.call('fdb_import_brokers');
        expect(zoe.rawState()).toMatchObject({ profile: null, requests: {} });
        expect(await zoe.refusal('fdb_write_letters')).toContain('Tell me who you are first');
      });
    },
  );
