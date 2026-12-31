import { readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  diskFullAfter,
  EMAIL,
  installUpstream,
  Person,
  type Broker,
  type Installation,
} from '../person.test-helper.js';
import { readUpstreamState } from '../state/index.js';

// What upstream does on the send path (docs/research/upstream-findings.md, sections 4 to 6), on the
// real pinned release: see docs/upstream/versioning.md. The app's rules for consent, review and
// interrupted sends rest on this, so a failure here means that those need another look.
//
// Upstream waits two seconds between letters, and that cannot be changed from outside. So the tests
// use few letters and run side by side, each with a person and a mail server of its own.
const upstreamDirectory = liveUpstreamDirectory('the send-path contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.org' };
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' };
const CHARLIE: Broker = { name: 'Charlie Synthetic', email: 'privacy@charlie.example.org' };
const DELTA: Broker = { name: 'Delta Synthetic', email: 'privacy@delta.example.org' };

/** Prints where and how upstream would send mail, or why it refuses to. It connects to nothing. */
const SEND_ENDPOINT = `
import json
from fuck_data_brokers import errors, mailsettings
try:
    answer = mailsettings.endpoint({'email': 'zoe@example.org'}, 'SMTP', {})
except errors.Oops as problem:
    answer = str(problem)
print(json.dumps(answer))
`;

const HELD = /New first letters were not sent|New letters were not sent/;

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream send path (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;
      /** The disk is full from the moment that the mail server took a letter. */
      let onFullDisk: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
        onFullDisk = installUpstream(
          upstreamDirectory ?? '',
          diskFullAfter('smtplib.SMTP', 'sendmail'),
        );
      });

      afterAll(() => {
        upstream.remove();
        onFullDisk.remove();
      });

      // Tests that run side by side have to use their own onTestFinished, not the global one.
      const personWith = (test: TestContext, ...brokers: Broker[]): Promise<Person> =>
        Person.create(upstream, test.onTestFinished, {
          brokers,
          profile: { country: 'Australia' },
        });

      // First, because it takes longest: the others run beside it.
      it('a second run on the same folder gives up after ten seconds and changes nothing; another folder is not delayed', async (test) => {
        const person = await personWith(test, ALPHA, BRAVO);
        const other = await personWith(test);
        // Upstream holds the lock while it waits for an answer.
        await person.writeLetters({ limit: '1' });
        const letters = person.start('letters');
        await vi.waitFor(() => {
          expect(letters.output()).toContain('Write to them anyway? (y/N)');
        }, 10_000);
        const before = readFileSync(join(person.home, 'state.json'), 'utf8');

        const started = performance.now();
        let refusedAfter = 0;
        const [command, reason, elsewhere] = await Promise.all([
          person.command('send'),
          person.refusal('fdb_send', { accept_warning: 'yes' }).finally(() => {
            refusedAfter = performance.now() - started;
          }),
          other.command('status'),
        ]);
        expect(command.code).toBe(1);
        expect(command.output).toContain('Another run of this tool is still working');
        expect(command.elapsedMs).toBeGreaterThan(10_000);
        expect(reason).toContain('Another run of this tool is still working');
        expect(refusedAfter).toBeGreaterThan(10_000);
        expect(performance.now() - started).toBeLessThan(20_000);
        expect(elsewhere.code).toBe(0);
        expect(elsewhere.elapsedMs).toBeLessThan(5_000);

        expect(readFileSync(join(person.home, 'state.json'), 'utf8')).toBe(before);
        expect(person.delivered).toEqual([]);
        letters.closeInput();
        await letters.finished;
      });

      describe('consent for first letters', () => {
        it('letters asks without a terminal, and waits for an answer that never comes', async (test) => {
          const person = await personWith(test, ALPHA);
          const letters = person.start('letters');
          await vi.waitFor(() => {
            expect(letters.output()).toContain('Write to them anyway? (y/N)');
          }, 10_000);
          const ended = await Promise.race([
            letters.finished,
            new Promise((resolve) => setTimeout(resolve, 1_000, 'still waiting')),
          ]);
          expect(ended).toBe('still waiting');

          letters.closeInput();
          expect(await letters.finished).toMatchObject({ code: 130 });
          expect((await readUpstreamState(person.home)).requests).toEqual([]);
        });

        it.for([['send'], ['auto', '--send', '--limit', '0']])(
          '%s holds first letters without consent, but sends a queued answer',
          async (command, test) => {
            const person = await personWith(test, ALPHA, BRAVO);
            const [alpha, bravo] = await twoLetters(person);
            await person.receiveIdDemand(alpha);
            // By hand, because upstream takes the letter this answers as consent: see the test below.
            person.editState((state) => {
              Object.assign(state.requests[alpha.ref] ?? {}, { sent_at: 0 });
            });

            const result = await person.command(...command);
            expect(result.code).toBe(0);
            expect(result.output).toMatch(HELD);
            expect(person.delivered).toEqual([ALPHA.email]);
            expect(await person.states([bravo])).toEqual(['draft']);
          },
        );

        it('fdb_write_letters stores accept_warning, so a later send needs no consent', async (test) => {
          const person = await personWith(test, ALPHA);
          await person.writeLetters({ accept_warning: 'yes' });
          expect(person.rawState().letters_warning_accepted).toBe(true);
          expect(await person.call('fdb_send')).not.toHaveProperty('new_letters_held');
          expect(person.delivered).toEqual([ALPHA.email]);
        });

        it('fdb_send stores accept_warning, even when the only letter is refused', async (test) => {
          const person = await personWith(test, ALPHA);
          const [alpha] = await person.writeLetters();
          await person.replaceSmtp({
            limitSubjectsContaining: alpha?.ref ?? '',
            limitAnswer: '554 5.7.1 Message looks like spam',
          });
          expect(await person.call('fdb_send', { accept_warning: 'yes' })).toMatchObject({
            sent: [],
          });
          expect(person.rawState().letters_warning_accepted).toBe(true);
        });

        it('a form marked as submitted counts as having agreed too, although no letter ever went', async (test) => {
          const person = await personWith(test, ALPHA);
          await person.writeLetters();
          // A person cannot add a broker that has only a form, so this one is from the shipped list.
          await person.call('fdb_import_brokers');
          const { forms } = (await person.call('fdb_forms', { limit: '1' })) as {
            forms: { ref: string }[];
          };
          expect(forms).toHaveLength(1);
          expect(await person.call('fdb_send')).toHaveProperty('new_letters_held');
          expect(person.delivered).toEqual([]);

          await person.call('fdb_mark_sent', { refs: forms[0]?.ref ?? '' });
          expect(await person.call('fdb_send')).not.toHaveProperty('new_letters_held');
          expect(person.delivered).toEqual([ALPHA.email]);
          expect(person.rawState()).not.toHaveProperty('letters_warning_accepted');
        });

        it('a letter sent in a regional batch does not count as having agreed', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO);
          const [alpha] = await twoLetters(person);
          await person.call('fdb_mark_sent', { refs: alpha.ref });
          // By hand: batches are only for a few places, where ordinary letters are not written.
          person.editState((state) => {
            Object.assign(state.requests[alpha.ref] ?? {}, { regional_batch: true });
          });
          expect(await person.call('fdb_send')).toHaveProperty('new_letters_held');
          expect(person.delivered).toEqual([]);
        });

        it('someone who has sent one letter counts as having agreed, although nothing is stored', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO);
          const [alpha] = await twoLetters(person);
          await person.call('fdb_mark_sent', { refs: alpha.ref });
          expect(await person.call('fdb_send')).not.toHaveProperty('new_letters_held');
          expect(person.delivered).toEqual([BRAVO.email]);
          expect(person.rawState()).not.toHaveProperty('letters_warning_accepted');
        });
      });

      describe('the queue', () => {
        // The app has the person approve the whole queue because of this.
        it('nothing lets the caller name the items to send', async (test) => {
          const person = await personWith(test);
          const hint =
            'Upstream may have gained a way to send only some items: see "Consent and send-queue contract" in docs/design.md';
          const usage = async (command: string): Promise<string | undefined> =>
            /^usage: \S+ (.*(?:\n .*)*)/.exec(
              (await person.command(command, '--help')).output,
            )?.[1];
          expect(await usage('send'), hint).toBe('send [-h] [--limit LIMIT]');
          expect(await usage('auto'), hint).toBe('auto [-h] [--limit LIMIT] [--send] [--inbox]');

          const mcp = person.start('mcp');
          mcp.closeInput('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
          const { result } = JSON.parse((await mcp.finished).output) as {
            result: { tools: { name: string; inputSchema: { properties: object } }[] };
          };
          const send = result.tools.find((tool) => tool.name === 'fdb_send');
          expect(Object.keys(send?.inputSchema.properties ?? {}), hint).toEqual([
            'limit',
            'accept_warning',
          ]);
        });

        it('answers go first and are not counted in the limit, which is for first letters only', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO, CHARLIE, DELTA);
          const [alpha, bravo, charlie, delta] = await person.writeLetters();
          if (!alpha || !bravo || !charlie || !delta) throw new Error('Expected four letters');
          await person.receiveIdDemand(charlie);
          await person.receiveIdDemand(delta);

          expect((await person.command('send', '--limit', '1')).code).toBe(0);
          expect(person.delivered).toEqual([CHARLIE.email, DELTA.email, ALPHA.email]);
          expect(await person.states([alpha, bravo])).toEqual(['sent', 'draft']);
        });

        it('auto --send --limit 1 sends a queued answer and three first letters', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO, CHARLIE);
          const [alpha] = await person.writeLetters();
          if (!alpha) throw new Error('Expected a letter');
          await person.receiveIdDemand(alpha);

          // The limit is for writing: auto writes one more letter, to a broker on the shipped list.
          expect((await person.command('auto', '--send', '--limit', '1')).code).toBe(0);
          expect(person.delivered).toHaveLength(4);
          expect(person.delivered.slice(0, 3)).toEqual([ALPHA.email, BRAVO.email, CHARLIE.email]);
        });

        it('letters go two seconds apart, and each is saved before the next one goes', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO);
          const letters = await twoLetters(person);
          const sending = person.call('fdb_send', { accept_warning: 'yes' });
          const arrival = (count: number): Promise<number> =>
            vi.waitFor(
              () => {
                expect(person.delivered).toHaveLength(count);
                return performance.now();
              },
              { timeout: 10_000, interval: 10 },
            );
          const first = await arrival(1);
          await vi.waitFor(async () => {
            expect(await person.states(letters)).toEqual(['sent', 'draft']);
          });
          expect(person.delivered).toHaveLength(1);
          expect((await arrival(2)) - first).toBeGreaterThan(1_800);
          await sending;
          expect(await person.states(letters)).toEqual(['sent', 'sent']);
        });

        it('sent_ids keeps the Message-IDs of the last ten letters', async (test) => {
          const person = await personWith(test, ALPHA);
          const [alpha] = await person.writeLetters();
          if (!alpha) throw new Error('Expected a letter');
          await person.receiveIdDemand(alpha);
          const earlier = Array.from({ length: 10 }, (_, n) => `<${String(n)}@example.org>`);
          person.editState((state) => {
            Object.assign(state.requests[alpha.ref] ?? {}, { sent_ids: earlier });
          });

          await person.call('fdb_send');
          const raw = person.smtp.messages[0]?.raw ?? '';
          const sent = /^Message-ID:\s*(<[^>]*>)/im.exec(raw)?.[1];
          expect(sent).toMatch(/@example\.org>$/);
          expect((await person.request(alpha)).sentIds).toEqual([...earlier.slice(1), sent]);
        });
      });

      describe('refusals', () => {
        it('a 550 recipient becomes form if the broker has a page, or else bounced, and the rest go', async (test) => {
          const person = await personWith(
            test,
            { ...ALPHA, email: 'dead@alpha.example.org', website: 'https://alpha.example.org' },
            { ...BRAVO, email: 'dead@bravo.example.org' },
            CHARLIE,
          );
          const letters = await person.writeLetters();
          await person.replaceSmtp({ refuseRecipientsContaining: 'dead@' });

          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(person.delivered).toEqual([CHARLIE.email]);
          expect(await Promise.all(letters.map((letter) => person.request(letter)))).toMatchObject([
            { state: 'form', hasFormSheet: true, bouncedTo: 'dead@alpha.example.org' },
            { state: 'bounced', hasFormSheet: false, bouncedTo: 'dead@bravo.example.org' },
            { state: 'sent' },
          ]);
        });

        it.for([
          '553 5.7.1 marker: Sender address rejected: not owned by user',
          '554 5.7.1 marker: Relay access denied',
          '550 5.7.1 marker: Refused by policy',
        ] as const)(
          'a refusal with "%s" by the rules of the mail server keeps the letter, and its words',
          async (answer, test) => {
            const person = await personWith(test, ALPHA, BRAVO);
            const letters = await person.writeLetters();
            await person.replaceSmtp({ recipientAnswer: () => answer });

            expect(await person.call('fdb_send', { accept_warning: 'yes' })).toMatchObject({
              sent: [],
              refused: [expect.stringContaining('marker'), expect.stringContaining('marker')],
            });
            expect(await person.states(letters)).toEqual(['draft', 'draft']);
            for (const letter of letters) {
              const { sendRefused, log } = await person.request(letter);
              expect(sendRefused).toBe(true);
              expect(log.at(-1)).toMatch(/Your mail server refused this email: .*5\.7\.1 marker/);
            }
            await person.replaceSmtp();
            await person.call('fdb_send');
            expect(await person.states(letters)).toEqual(['sent', 'sent']);
          },
        );

        it.for(['550 marker', '550 5.7.1 marker: User unknown'] as const)(
          'a refusal with "%s" counts as a missing address, and nothing is kept of its words',
          async (answer, test) => {
            const person = await personWith(test, ALPHA, BRAVO);
            const letters = await person.writeLetters();
            await person.replaceSmtp({ recipientAnswer: () => answer });

            const said = await person.call('fdb_send', { accept_warning: 'yes' });
            expect(await person.states(letters)).toEqual(['bounced', 'bounced']);
            const log = letters.flatMap(({ ref }) => person.rawState().requests[ref]?.['log']);
            for (const { email } of [ALPHA, BRAVO]) {
              expect(log).toContainEqual(
                expect.stringContaining(`Bounced: ${email} does not exist.`),
              );
            }
            const everything = JSON.stringify([said, person.rawState()]);
            for (const words of ['5.7.1', 'marker']) expect(everything).not.toContain(words);
          },
        );

        it('no command brings a letter back that bounced, except a new address from the company', async (test) => {
          const person = await personWith(
            test,
            { ...ALPHA, website: 'https://alpha.example.org' },
            BRAVO,
          );
          const letters = await twoLetters(person);
          const [alpha, bravo] = letters;
          await person.replaceSmtp({ recipientAnswer: () => '550 5.1.1 No such user' });
          await person.call('fdb_send', { accept_warning: 'yes' });
          await person.replaceSmtp();
          expect(await person.states(letters)).toEqual(['form', 'bounced']);

          for (const { name } of [ALPHA, BRAVO])
            await person.call('fdb_write_letters', { match: name });
          for (const email of ['other@bravo.example.org', BRAVO.email]) {
            expect(await person.command('fix', BRAVO.name, '--email', email)).toMatchObject({
              code: 0,
            });
          }
          await person.command('skip', bravo.ref);
          await person.command('skip', bravo.ref, '--undo');
          await person.call('fdb_mark_sent', { refs: bravo.ref });
          await person.command('formproblem', bravo.ref, 'retry');
          await person.command('noid', bravo.ref);
          const reply = (text: string): Promise<unknown> =>
            person.call('fdb_read_reply', { ref: bravo.ref, text });
          await reply(`Please send your request to ${BRAVO.email} instead.`);
          expect(await person.states(letters)).toEqual(['form', 'bounced']);
          expect(Object.keys(person.rawState().requests)).toHaveLength(2);
          await person.call('fdb_send');
          expect(person.delivered).toEqual([]);

          await reply('Please send your request to dpo@bravo.example.org instead.');
          expect(await person.states(letters)).toEqual(['form', 'draft']);
          // This writes a letter in place of the form, but one that says something untrue.
          await person.command('noid', alpha.ref);
          expect(await person.states(letters)).toEqual(['draft', 'draft']);
          expect(person.rawState().requests[alpha.ref]?.['body']).toMatch(/form.*identity/is);
        });

        it('a 4xx refusal stops the run: earlier letters stay recorded, that one and the rest stay queued', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO, CHARLIE);
          const letters = await person.writeLetters();
          await person.replaceSmtp({ limitSubjectsContaining: letters[1]?.ref ?? '' });

          const reason = await person.refusal('fdb_send', { accept_warning: 'yes' });
          expect(reason).toContain('1 sent and recorded, then it stopped');
          expect(person.delivered).toEqual([ALPHA.email]);
          expect(await person.states(letters)).toEqual(['sent', 'draft', 'draft']);
          expect((await person.request(letters[1] ?? { ref: '', to: '' })).sendRefused).toBe(false);
        });

        it('a permanent refusal that speaks of a limit stops the run too', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO);
          const letters = await twoLetters(person);
          await person.replaceSmtp({
            limitSubjectsContaining: letters[0].ref,
            limitAnswer: '550 5.7.1 Daily sending limit exceeded',
          });

          const reason = await person.refusal('fdb_send', { accept_warning: 'yes' });
          expect(reason).toContain('Your email provider stopped sending');
          expect(person.delivered).toEqual([]);
          expect(await person.states(letters)).toEqual(['draft', 'draft']);
        });

        it('a letter refused for another reason stays queued, and goes last next time', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO);
          const [alpha, bravo] = await twoLetters(person);
          await person.replaceSmtp({
            limitSubjectsContaining: alpha.ref,
            limitAnswer: '554 5.7.1 Message looks like spam',
          });

          expect(await person.call('fdb_send', { accept_warning: 'yes' })).toMatchObject({
            sent: [bravo.ref],
            refused: [expect.stringContaining('Message looks like spam') as string],
          });
          expect(await person.request(alpha)).toMatchObject({ state: 'draft', sendRefused: true });

          await person.addBroker(CHARLIE);
          await person.writeLetters();
          await person.replaceSmtp();
          await person.call('fdb_send');
          expect(person.delivered).toEqual([CHARLIE.email, ALPHA.email]);
          expect(await person.request(alpha)).toMatchObject({ state: 'sent', sendRefused: false });
        });

        it('three such refusals in a row stop the run', async (test) => {
          const person = await personWith(test, ALPHA, BRAVO, CHARLIE, DELTA);
          const letters = await person.writeLetters();
          await person.replaceSmtp({
            limitSubjectsContaining: 'req-',
            limitAnswer: '554 5.7.1 Message looks like spam',
          });

          const reason = await person.refusal('fdb_send', { accept_warning: 'yes' });
          expect(reason).toContain('refused 3 letters in a row');
          const requests = await Promise.all(letters.map((letter) => person.request(letter)));
          expect(requests.map((request) => request.sendRefused)).toEqual([true, true, true, false]);
          expect(await person.states(letters)).toEqual(['draft', 'draft', 'draft', 'draft']);
        });
      });

      describe('the port and encryption for sending', () => {
        const SECURITY = 'FDB_SMTP_SECURITY must be ssl or starttls';
        const PORT = 'FDB_SMTP_PORT must be a port number';
        const DEFAULT = { port: 587, implicit: false };
        it.for<[Record<string, string>, object | string]>([
          [{}, DEFAULT],
          [{ FDB_SMTP_PORT: '', FDB_SMTP_SECURITY: '' }, DEFAULT],
          [{ FDB_SMTP_SECURITY: 'starttls' }, DEFAULT],
          [{ FDB_SMTP_SECURITY: 'STARTTLS' }, DEFAULT],
          [{ FDB_SMTP_SECURITY: 'ssl' }, { port: 465, implicit: true }],
          // Without a mode, the port 465 chooses it. For reading, the port never does.
          [{ FDB_SMTP_PORT: '465' }, { port: 465, implicit: true }],
          [{ FDB_SMTP_PORT: '00465' }, { port: 465, implicit: true }],
          [{ FDB_SMTP_PORT: '25' }, { port: 25, implicit: false }],
          [
            { FDB_SMTP_PORT: '465', FDB_SMTP_SECURITY: 'starttls' },
            { port: 465, implicit: false },
          ],
          [
            { FDB_SMTP_PORT: '587', FDB_SMTP_SECURITY: 'ssl' },
            { port: 587, implicit: true },
          ],
          [{ FDB_SMTP_HOST: 'smtp.example.org:2525' }, { port: 2525, implicit: false }],
          [
            { FDB_SMTP_HOST: 'smtp.example.org:2525', FDB_SMTP_PORT: '587' },
            { port: 587, implicit: false },
          ],
          [{ FDB_SMTP_SECURITY: 'none' }, SECURITY],
          [{ FDB_SMTP_SECURITY: 'tls' }, SECURITY],
          [{ FDB_SMTP_SECURITY: ' ssl' }, SECURITY],
          [{ FDB_SMTP_SECURITY: 'ssl\n' }, SECURITY],
          [{ FDB_SMTP_PORT: '0' }, PORT],
          [{ FDB_SMTP_PORT: '65536' }, PORT],
          [{ FDB_SMTP_PORT: ' 587' }, PORT],
          [{ FDB_SMTP_PORT: '587\n' }, PORT],
        ])('upstream itself reads %j as %j', async ([settings, expected]) => {
          // The app refuses some of these before upstream sees them, so upstream is asked directly.
          const answer = await upstream.ask(SEND_ENDPOINT, {
            FDB_SMTP_HOST: 'smtp.example.org',
            ...settings,
          });
          if (typeof expected === 'string') expect(answer).toContain(expected);
          else expect(answer).toMatchObject(expected);
        });

        it('gives up without sending the login when the server does not offer STARTTLS', async (test) => {
          const person = await personWith(test, ALPHA);
          const letters = await person.writeLetters();
          let received = '';
          const server = createServer((client) => {
            client.write('220 fake\r\n');
            client.on('data', (data) => {
              received += data.toString();
              client.write(/^quit/i.test(data.toString()) ? '221 fake\r\n' : '250 fake\r\n');
            });
            client.on('error', () => client.destroy());
          });
          test.onTestFinished(() => {
            server.close();
          });
          await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
          person.settings = {
            FDB_SMTP_PORT: String((server.address() as AddressInfo).port),
            FDB_SMTP_SECURITY: 'starttls',
          };

          const reason = await person.refusal('fdb_send', { accept_warning: 'yes' });
          expect(reason).toContain('STARTTLS extension not supported');
          expect(received).toMatch(/^ehlo localhost\r\n(quit\r\n)?$/i);
          expect(await person.states(letters)).toEqual(['draft']);
        });
      });

      it('a connection lost after the mail server took a letter: the next send repeats it, although upstream says it will not', async (test) => {
        const person = await personWith(test, ALPHA, BRAVO);
        const letters = await twoLetters(person);
        // Hangs up in place of passing on the answer to letter 2.
        const relay = createServer((client) => {
          const server = connect(person.smtp.port, person.smtp.host);
          client.pipe(server);
          server.on('data', (data) => {
            if (person.delivered.length < 2) client.write(data);
            else client.destroy();
          });
          client.on('error', () => server.destroy());
          client.on('close', () => server.destroy());
          server.on('error', () => client.destroy());
        });
        test.onTestFinished(() => {
          relay.close();
        });
        await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
        const { port } = relay.address() as AddressInfo;
        person.settings = { FDB_SMTP_PORT: String(port) };

        const reason = await person.refusal('fdb_send', { accept_warning: 'yes' });
        expect(reason).toContain('1 sent and recorded, then it stopped');
        expect(reason).toContain('nothing will be sent twice');
        expect(person.delivered).toEqual([ALPHA.email, BRAVO.email]);
        expect(await person.states(letters)).toEqual(['sent', 'draft']);

        person.settings = {};
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email, BRAVO.email, BRAVO.email]);
      });

      it('a letter that upstream could not record: every further send repeats it', async (test) => {
        const person = await Person.create(onFullDisk, test.onTestFinished, {
          brokers: [ALPHA, BRAVO],
          profile: { country: 'Australia' },
        });
        const letters = await twoLetters(person);
        const before = person.savedState;
        for (const times of [1, 2, 3]) {
          expect(await person.refusal('fdb_send', { accept_warning: 'yes' })).toContain(
            'No space left on device',
          );
          expect(person.delivered).toEqual(Array(times).fill(ALPHA.email));
        }
        // Nothing tells that it went, and the letters after it do not go at all.
        expect(person.savedState).toBe(before);
        expect(await person.states(letters)).toEqual(['draft', 'draft']);
      });

      it('alias_domain: each letter goes From an address for that broker, with a hidden copy to the person', async (test) => {
        const person = await personWith(test, { ...ALPHA, name: 'Alpha Synthetic Data Pty Ltd' });
        // By hand, because fdb_setup refuses this setting.
        person.editState((state) => {
          state.profile['alias_domain'] = 'optout.example.org';
        });
        await person.writeLetters();
        await person.call('fdb_send', { accept_warning: 'yes' });

        const [message] = person.smtp.messages;
        expect(message).toMatchObject({
          envelopeFrom: 'alpha-synthetic-data@optout.example.org',
          envelopeTo: [ALPHA.email, EMAIL],
        });
        const headers = message?.raw.split('\r\n\r\n')[0];
        expect(headers).toMatch(/^From: alpha-synthetic-data@optout\.example\.org$/m);
        expect(headers).not.toMatch(/^Bcc:/im);
      });
    },
  );

async function twoLetters(person: Person) {
  const [first, second] = await person.writeLetters();
  if (!first || !second) throw new Error('Expected two letters');
  return [first, second] as const;
}
