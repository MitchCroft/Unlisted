import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import {
  asPersonId,
  asRequestRef,
  Secret,
  type LetterId,
  type MailboxLogin,
  type SendOptions,
  type SendResult,
  type UpstreamGateway,
} from '@unlisted/core';
import {
  EVERY_BROKER,
  type FakePersonRepository,
  FakeTimers,
  HELD,
  heldUntil,
  NEVER_STOPS,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
  takeBack,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import {
  diskFullAfter,
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { REAL_TIMERS } from './real-timers.test-helper.js';
import { PAUSE_MS } from './send-watch.js';

// Sending and reading mail on the real pinned release, with mail servers on this machine only: what
// goes wrong there, and what the app then says (docs/research/upstream-findings.md, sections 5 and 7).
// The common cases are in the suites that the fake passes too.
const upstreamDirectory = liveUpstreamDirectory('the test of sending and reading mail', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const broker = (name: string): Broker => ({
  name: `${name} Synthetic`,
  email: `privacy@${name.toLowerCase()}.example.org`,
});
const [ALPHA, BRAVO, CHARLIE] = [broker('Alpha'), broker('Bravo'), broker('Charlie')];

const person = asPersonId('11111111-1111-4111-8111-111111111111');

/** Upstream waits two seconds after each letter. */
const FAST = `
import time
sleep = time.sleep
time.sleep = lambda seconds: sleep(min(seconds, 0.01))
`;

const NOTHING_WENT = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
} as const;
/** Upstream is killed right after it saved what it read. */
const KILLED_AFTER_READING = `
import imaplib, os, signal
login, replace = imaplib.IMAP4.login, os.replace

def then_last(*args, **more):
    answer = login(*args, **more)
    os.replace = last
    return answer

def last(source, target, **more):
    replace(source, target, **more)
    if str(target).endswith('state.json'):
        os.kill(os.getpid(), signal.SIGKILL)

imaplib.IMAP4.login = then_last
`;
/** The same, and only half of it is saved. */
const KILLED_WITH_HALF_SAVED = KILLED_AFTER_READING.replace(
  '    replace(source, target, **more)\n',
  `    if str(target).endswith('state.json'):
        with open(source, 'r+b') as file:
            file.truncate(os.path.getsize(source) // 2)
    replace(source, target, **more)
`,
);

/** The same between the two files of a save: the record that it replaces is kept, and still in place. */
const KILLED_BEFORE_REPLACING = KILLED_AFTER_READING.replace(
  '    replace(source, target, **more)\n    if',
  '    if',
).concat(`
def last(source, target, **more):
    if str(target).endswith('state.json'):
        os.kill(os.getpid(), signal.SIGKILL)
    replace(source, target, **more)
`);
/** Notes which of the two files upstream puts in place, one after the other, and what is in them. */
const SAVES_NOTED = `
import hashlib, os
replace = os.replace

def noted(source, target, **more):
    folder, name = os.path.split(str(target))
    if name.startswith('state.'):
        with open(source, 'rb') as file, open(os.path.join(folder, 'saves'), 'a') as saves:
            saves.write(name + ' ' + hashlib.sha256(file.read()).hexdigest() + '\\n')
    replace(source, target, **more)

os.replace = noted
`;

const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] mail on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;
      let fullAfterLetter: Installation;
      let fullAfterMail: Installation;
      let fullOnce: Installation;
      let killedAfterReading: Installation;
      let killedWithHalfSaved: Installation;
      let killedBeforeReplacing: Installation;
      let savesNoted: Installation;
      /** Waits as long as it does for everybody. */
      let atItsPace: Installation;

      beforeAll(() => {
        const directory = upstreamDirectory ?? '';
        upstream = installUpstream(directory, FAST);
        fullAfterLetter = installUpstream(
          directory,
          FAST + diskFullAfter('smtplib.SMTP', 'sendmail'),
        );
        fullAfterMail = installUpstream(directory, FAST + diskFullAfter('imaplib.IMAP4', 'login'));
        fullOnce = installUpstream(directory, FAST + diskFullAfter('imaplib.IMAP4', 'login', 1));
        killedAfterReading = installUpstream(directory, KILLED_AFTER_READING);
        killedWithHalfSaved = installUpstream(directory, KILLED_WITH_HALF_SAVED);
        killedBeforeReplacing = installUpstream(directory, KILLED_BEFORE_REPLACING);
        savesNoted = installUpstream(directory, FAST + SAVES_NOTED);
        atItsPace = installUpstream(directory);
      });
      afterAll(() => {
        for (const { remove } of [
          upstream,
          fullAfterLetter,
          fullAfterMail,
          fullOnce,
          killedAfterReading,
          killedWithHalfSaved,
          killedBeforeReplacing,
          savesNoted,
          atItsPace,
        ]) {
          remove();
        }
      });

      interface Zoe {
        readonly zoe: Person;
        readonly letters: readonly Letter[];
        readonly gateway: UpstreamGateway;
        readonly people: FakePersonRepository;
        readonly logger: RecordingLogger;
        readonly send: (mailbox?: MailboxLogin) => Promise<SendResult>;
        /** Without asking the mail server first. For how upstream itself takes the answers of the server. */
        readonly sendAllTheSame: (mailbox?: MailboxLogin) => Promise<SendResult>;
        /** The entries that say what went wrong. */
        readonly problems: () => unknown[];
      }

      async function personWith(
        { onTestFinished }: TestContext,
        brokers: readonly Broker[],
        installation = upstream,
      ): Promise<Zoe> {
        const own = installation === atItsPace ? atItsPace : upstream;
        const zoe = await Person.create(own, onTestFinished, { brokers });
        const letters = await zoe.writeLetters();
        const logger = new RecordingLogger();
        const people = peopleWhoAgreed(person);
        const gateway = new SubprocessUpstreamGateway({
          folders: { open: () => Promise.resolve(zoe.home) },
          client: new UpstreamMcpClient({ command: installation.mcp, logger }),
          inherited: { PATH: '/usr/bin:/bin' },
          runs: new RecordingRuns(),
          logger,
          mailCertificates: zoe.certificates,
          mailServers: mailServersOnLoopback(),
          mailCheck: installation.mailCheck(zoe.certificates),
          people,
          // With `FAST` there is no pause to stop in, so nobody looks.
          timers: installation === atItsPace ? REAL_TIMERS : new FakeTimers(),
        });
        const sendWith =
          (more: Partial<SendOptions>) =>
          async (mailbox = zoe.mailbox): Promise<SendResult> => {
            const { waiting } = await gateway.readRecord(person);
            const options = {
              approved: waiting,
              acceptFirstLetterWarning: true,
              chosen: EVERY_BROKER,
              ...more,
            };
            return gateway.sendQueued(person, mailbox, options, HELD);
          };
        return {
          zoe,
          letters,
          gateway,
          people,
          logger,
          send: sendWith({}),
          sendAllTheSame: sendWith({ sendAllTheSame: true }),
          problems: () => logger.entries.filter(({ level }) => level !== 'info'),
        };
      }

      const sendingBy = (zoe: Person, port: number): MailboxLogin => ({
        ...zoe.mailbox,
        settings: { ...zoe.mailbox.settings, sending: { ...zoe.mailbox.settings.sending, port } },
      });

      /** More than the 30 days that a broker gets to answer. */
      const monthPasses = (zoe: Person): void => {
        zoe.editState(({ requests }) => {
          for (const request of Object.values(requests)) {
            for (const time of ['sent_at', 'due_at']) {
              if (request[time]) request[time] = Number(request[time]) - 40 * 24 * 60 * 60;
            }
          }
        });
      };

      /** Beside an answer. Upstream takes the answer away whenever a letter goes again, so this edits. */
      const letterWaitsAgain = (zoe: Person, ref: string): void => {
        zoe.editState(({ requests }) => {
          Object.assign(requests[ref] ?? {}, { state: 'draft' });
        });
      };

      /** Hangs up in place of passing on the answer to the letter with this number. */
      const hangingUpAt = async (
        test: TestContext,
        zoe: Person,
        number: number,
      ): Promise<MailboxLogin> => {
        const port = await relayed(test, zoe, (data, client) => {
          if (zoe.delivered.length < number) client.write(data);
          else client.destroy();
        });
        return sendingBy(zoe, port);
      };

      /** Stands before the server that takes letters, and gives what it says to `pass`. */
      async function relayed(
        { onTestFinished }: TestContext,
        zoe: Person,
        pass: (data: Buffer, client: Socket) => void,
      ): Promise<number> {
        const relay = createServer((client) => {
          const server = connect(zoe.smtp.port, zoe.smtp.host);
          client.pipe(server);
          server.on('data', (data) => {
            pass(data, client);
          });
          client.on('error', () => server.destroy());
          client.on('close', () => server.destroy());
          server.on('error', () => client.destroy());
        });
        onTestFinished(() => {
          relay.close();
        });
        await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
        return (relay.address() as AddressInfo).port;
      }

      it('[consent-send-queue] sends in batches, with the answer in the first', async (test) => {
        const brokers = Array.from({ length: 12 }, (_, at) => broker(`Broker-${String(at + 10)}`));
        const { zoe, letters, send, logger, problems } = await personWith(test, brokers);
        const [first] = letters;
        if (first === undefined) throw new Error('Expected a letter');
        await zoe.receiveIdDemand(first);

        const result = await send();
        expect(result).toEqual({
          ...NOTHING_WENT,
          sent: [
            { ref: first.ref, followUp: 'answer-wants_id' },
            ...letters.slice(1).map(({ ref }) => ({ ref })),
          ],
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual(brokers.map(({ email }) => email));
        expect(problems()).toEqual([]);
        const tools = logger.entries.map(({ fields }) => fields['tool']);
        expect(tools.filter((tool) => tool === 'fdb_send')).toHaveLength(2);
      });

      it('[failure-contract] tells apart what the mail server took, refused and does not know', async (test) => {
        const dead = { name: 'Dead Synthetic', email: 'dead@delta.example.org' };
        const { zoe, letters, send, gateway } = await personWith(test, [ALPHA, BRAVO, dead]);
        const [alpha, bravo, delta] = letters;
        if (!alpha || !delta || !bravo) throw new Error('Expected 3 letters');
        await zoe.receiveIdDemand(alpha);
        await zoe.receiveIdDemand(delta);
        letterWaitsAgain(zoe, delta.ref);
        const answer = { ref: alpha.ref, followUp: 'answer-wants_id' };
        await zoe.replaceSmtp({
          refuseRecipientsContaining: 'dead@',
          limitSubjectsContaining: alpha.ref,
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: bravo.ref }],
          bounced: [{ ref: delta.ref, followUp: 'answer-wants_id' }, { ref: delta.ref }],
          refused: [answer],
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toMatchObject([answer]);

        await zoe.replaceSmtp();
        expect(await send()).toEqual({ ...NOTHING_WENT, sent: [answer], mayHaveGone: 'none' });
        expect(zoe.delivered).toEqual([ALPHA.email]);
      });

      it('[failure-contract] an answer that the mail server refused counts as sent once the first letter of its request goes, and the result says that it was refused', async (test) => {
        const { zoe, letters, send, gateway } = await personWith(test, [ALPHA]);
        const ref = letters[0]?.ref ?? '';
        await zoe.receiveIdDemand({ ref, to: ALPHA.email });
        letterWaitsAgain(zoe, ref);
        const { waiting } = await gateway.readRecord(person);
        expect(waiting).toMatchObject([
          { followUp: 'answer-wants_id' },
          { ref, kind: 'first-letter' },
        ]);
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'Re: ',
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref }],
          refused: [{ ref, followUp: 'answer-wants_id' }],
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual([ALPHA.email]);
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
      });

      it.for([
        ['553 5.7.1 marker: Sender address rejected: not owned by user', 'sender-refused'],
        ['554 5.7.1 marker: Relay access denied', 'sender-refused'],
        ['550 5.7.1 marker: refused by policy', 'sender-refused'],
        ['550 5.1.1 marker: no such user', 'addresses-refused'],
        ['550 marker', 'addresses-refused'],
      ] as const)(
        '[failure-contract] a mail server that refuses every address with "%s" gets no letter, and all of them once it takes them; it gets one when the person sends all the same',
        async ([answer, stopped], test) => {
          const brokers = Array.from({ length: 12 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const zoes = await personWith(test, brokers);
          const { zoe, gateway, logger, problems } = zoes;
          const ids = zoes.letters.map(({ ref }) => ({ ref }));
          await zoe.replaceSmtp({ recipientAnswer: () => answer });
          const before = zoe.savedState;
          const result = await zoes.send();
          expect(result).toEqual({
            ...NOTHING_WENT,
            refusedWhenAsked: ids.slice(0, 5),
            stopped,
            mayHaveGone: 'none',
          });
          expect(zoe.savedState).toBe(before);
          expect(problems()).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: stopped } },
          ]);

          const lost = ids.slice(0, 1);
          const second = await zoes.sendAllTheSame();
          expect(second).toEqual({
            ...NOTHING_WENT,
            bounced: lost,
            doubtfulBounces: lost,
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          expect((await gateway.readRecord(person)).waiting).toHaveLength(11);
          expect(problems().slice(1)).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: 'addresses-refused' } },
            { fields: { sent: 0, bounced: 1, doubtful: 1, refused: 0 } },
          ]);
          expect(JSON.stringify([result, second])).not.toContain('marker');
          expect(logger.contains('marker')).toBe(false);

          await zoe.replaceSmtp();
          expect(await zoes.send()).toEqual({
            ...NOTHING_WENT,
            sent: ids.slice(1),
            mayHaveGone: 'none',
          });
        },
      );

      /** Reminders to that many brokers wait, and nothing else. */
      async function withReminders(
        test: TestContext,
        count: number,
      ): Promise<Zoe & { readonly ids: readonly LetterId[] }> {
        const brokers = Array.from({ length: count }, (_, at) =>
          broker(`Broker-${String(at + 10)}`),
        );
        const zoes = await personWith(test, brokers, atItsPace);
        const { zoe, letters, gateway } = zoes;
        await zoe.call('fdb_mark_sent', { refs: letters.map(({ ref }) => ref).join(',') });
        monthPasses(zoe);
        await gateway.prepare(person, { ...EVERY_BROKER, letters: 0, forms: 0 }, NEVER_STOPS);
        const ids = letters.map(({ ref }) => ({
          ref: asRequestRef(ref),
          followUp: 'reminder',
        }));
        expect((await gateway.readRecord(person)).waiting).toMatchObject(ids);
        return { ...zoes, ids };
      }

      // Without a stop in the pause between two letters, this mail server gets each of them, and upstream
      // never sends those again. An odd answer to the end of the connection hides the interrupt from
      // upstream, which then ends for that reason.
      it.for([
        [60, undefined],
        [5, '421 4.3.2 marker'],
        [5, '250 2.0.0 marker'],
      ] as const)(
        '[failure-contract] a mail server that takes one letter and then refuses everyone costs two of %i waiting reminders (it ends the connection with "%s")',
        async ([count, quitAnswer], test) => {
          const { zoe, ids, gateway, sendAllTheSame, problems, logger } = await withReminders(
            test,
            count,
          );
          await zoe.replaceSmtp({
            recipientAnswer: (_address, number) =>
              number > 1 ? '550 5.7.1 marker: refused by policy' : undefined,
            ...(quitAnswer === undefined ? {} : { quitAnswer }),
          });
          expect(await sendAllTheSame()).toEqual({
            ...NOTHING_WENT,
            sent: ids.slice(0, 1),
            bounced: ids.slice(1, 3),
            doubtfulBounces: ids.slice(1, 3),
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          expect((await gateway.readRecord(person)).waiting).toMatchObject(ids.slice(3));
          expect(zoe.delivered).toHaveLength(1);
          expect(problems()).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: 'addresses-refused' } },
            { fields: { sent: 1, bounced: 2, doubtful: 2, refused: 0 } },
          ]);
          expect(logger.contains('marker')).toBe(false);
        },
      );

      it('[consent] a batch ends in the pause after the letter during which the consent was taken back', async (test) => {
        const { zoe, ids, people, gateway, send, problems } = await withReminders(test, 20);
        const { waiting } = await gateway.readRecord(person);
        const sending = send();
        await vi.waitFor(
          () => {
            expect(zoe.delivered).toHaveLength(3);
          },
          { timeout: 60_000, interval: 5 },
        );
        await takeBack(people, person);
        const result = await sending;
        const went = zoe.delivered.length;
        expect([3, 4]).toContain(went);
        expect(result).toEqual({
          ...NOTHING_WENT,
          sent: ids.slice(0, went),
          stopped: 'no-consent',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toEqual(waiting.slice(went));
        expect(problems()).toMatchObject([
          { message: 'Sending mail stopped', fields: { failure: 'no-consent' } },
        ]);
      });

      // What `SendWatch` goes by. If a release does otherwise, a stop can hit the middle of a letter.
      it('[failure-contract] waits two seconds after it has saved a letter, whatever became of that one, before it begins the next', async (test) => {
        const names = ['Taken', 'Dead', 'Spam', 'Again', 'Last'];
        const { zoe, letters, logger } = await personWith(test, names.map(broker), atItsPace);
        const file = join(zoe.home, 'state.json');
        const told = (): number => {
          const { requests } = zoe.rawState();
          return Object.values(requests).filter(
            (request) => request['state'] !== 'draft' || 'send_refused' in request,
          ).length;
        };
        const stamp = (): bigint => statSync(file, { bigint: true }).ctimeNs;
        // The last look that found the record as it was before the last save.
        let savedAfter = -Infinity;
        let [last, lookedAt] = [stamp(), performance.now()];
        const looks = setInterval(() => {
          const [now, found] = [performance.now(), stamp()];
          if (found !== last) [last, savedAfter] = [found, lookedAt];
          lookedAt = now;
        }, 5);
        test.onTestFinished(() => {
          clearInterval(looks);
        });
        const begun: { readonly told: number; readonly afterMs: number }[] = [];
        await zoe.replaceSmtp({
          limitSubjectsContaining: letters[2]?.ref ?? '',
          limitAnswer: '554 5.7.1 marker looks like spam',
          // Upstream waits for the answer to this meanwhile.
          recipientAnswer: (address) => {
            begun.push({ told: told(), afterMs: performance.now() - savedAfter });
            return address.includes('dead') ? '550 5.1.1 marker' : undefined;
          },
        });
        const answer = await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(answer).toMatchObject({ sent: expect.any(Array) as unknown });
        // Each one is in the record before the next one begins.
        expect(begun.map((letter) => letter.told)).toEqual([0, 1, 2, 3, 4]);
        for (const { afterMs } of begun.slice(1)) {
          expect(afterMs).toBeGreaterThanOrEqual(PAUSE_MS);
          expect(afterMs).toBeLessThan(Infinity);
        }
        expect(told()).toBe(5);
        expect(logger.entries).toEqual([]);
      });

      it.for(['421 4.3.2 marker', '502 5.5.2 marker', '250 2.0.0 marker'] as const)(
        '[failure-contract] a mail server that answers the end of the connection with "%s" gets all letters, and that does not hide that it refuses everyone',
        async (quitAnswer, test) => {
          const brokers = Array.from({ length: 13 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const { zoe, letters, problems, logger, ...zoes } = await personWith(test, brokers);
          const ids = letters.map(({ ref }) => ({ ref }));
          await zoe.replaceSmtp({ quitAnswer, recipientAnswer: () => '550 5.7.1 marker' });
          expect(await zoes.sendAllTheSame()).toEqual({
            ...NOTHING_WENT,
            bounced: ids.slice(0, 1),
            doubtfulBounces: ids.slice(0, 1),
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          await zoe.replaceSmtp({ quitAnswer });
          expect(await zoes.send()).toEqual({
            ...NOTHING_WENT,
            sent: ids.slice(1),
            mayHaveGone: 'none',
          });
          expect(zoe.delivered).toHaveLength(12);
          expect(problems().at(-1)).toMatchObject({
            message: 'Sending mail went on after an error',
          });
          expect(logger.contains('marker')).toBe(false);
        },
      );

      it('[failure-contract] a mail server that begins to refuse every address in the middle of a batch gets no other one', async (test) => {
        const brokers = Array.from({ length: 13 }, (_, at) => broker(`Broker-${String(at + 10)}`));
        const { zoe, letters, sendAllTheSame, gateway } = await personWith(test, brokers);
        await zoe.replaceSmtp({
          recipientAnswer: (_address, number) =>
            number > 4 ? '550 5.7.1 marker: refused by policy' : undefined,
        });
        const ids = letters.map(({ ref }) => ({ ref }));
        expect(await sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: ids.slice(0, 4),
          bounced: ids.slice(4, 11),
          doubtfulBounces: ids.slice(4, 11),
          stopped: 'addresses-refused',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toMatchObject(ids.slice(11));
      });

      /** The answer to one letter and a reminder of it wait, with the first letter to another broker. */
      async function answerAndReminder({ zoe, letters, gateway }: Zoe): Promise<LetterId[]> {
        const [ref, other] = letters.map((letter) => asRequestRef(letter.ref));
        if (ref === undefined || other === undefined) throw new Error('Expected 2 letters');
        await zoe.call('fdb_mark_sent', { refs: ref });
        const text = 'Please send a copy of your government-issued photo ID.';
        await gateway.addReply(person, { ref, text }, NEVER_STOPS);
        monthPasses(zoe);
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 0 },
          NEVER_STOPS,
        );
        const ids = [
          { ref, followUp: 'answer-wants_id' },
          { ref, followUp: 'reminder' },
          { ref: other },
        ];
        expect((await gateway.readRecord(person)).waiting).toMatchObject(ids);
        return ids;
      }

      it('[failure-contract] counts a letter as sent that the mail server took after it had refused another one to the same address', async (test) => {
        const zoes = await personWith(test, [ALPHA, BRAVO]);
        const [answer, reminder, letter] = await answerAndReminder(zoes);
        await zoes.zoe.replaceSmtp({
          recipientAnswer: (_address, number) => (number === 1 ? '550 5.1.1 marker' : undefined),
        });
        expect(await zoes.sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: [reminder, letter],
          bounced: [answer],
          mayHaveGone: 'none',
        });
        expect(zoes.zoe.delivered).toEqual([ALPHA.email, BRAVO.email]);
      });

      it('[failure-contract] names an answer as bounced that was refused for its text, when the address is refused for the reminder after it', async (test) => {
        const zoes = await personWith(test, [ALPHA, BRAVO]);
        const [answer, reminder, letter] = await answerAndReminder(zoes);
        if (answer === undefined || reminder === undefined) throw new Error('Expected 3 letters');
        await zoes.zoe.replaceSmtp({
          limitSubjectsContaining: 'Re: ',
          limitAnswer: '554 5.7.1 marker looks like spam',
          recipientAnswer: (_address, number) => (number === 2 ? '550 5.1.1 marker' : undefined),
        });
        expect(await zoes.sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: [letter],
          bounced: [answer, reminder],
          mayHaveGone: 'none',
        });
        expect((await zoes.gateway.readRecord(person)).waiting).toEqual([]);
      });

      it.for([
        ['a page', { ...ALPHA, website: 'https://alpha.example.org' }],
        ['no page', ALPHA],
      ] as const)(
        '[failure-contract] does the same with a first letter, to a broker with %s',
        async ([, alpha], test) => {
          const { zoe, letters, sendAllTheSame } = await personWith(test, [alpha]);
          const ref = letters[0]?.ref ?? '';
          await zoe.receiveIdDemand({ ref, to: alpha.email });
          letterWaitsAgain(zoe, ref);
          await zoe.replaceSmtp({
            recipientAnswer: (_address, number) => (number === 1 ? '550 5.1.1 marker' : undefined),
          });
          expect(await sendAllTheSame()).toEqual({
            ...NOTHING_WENT,
            sent: [{ ref }],
            bounced: [{ ref, followUp: 'answer-wants_id' }],
            mayHaveGone: 'none',
          });
          expect(zoe.delivered).toEqual([alpha.email]);
        },
      );

      it('[failure-contract] says that more than one may have gone when it is cut off after another one had bounced', async (test) => {
        const zoes = await personWith(test, [ALPHA, BRAVO]);
        const [answer, reminder] = await answerAndReminder(zoes);
        await zoes.zoe.replaceSmtp({
          recipientAnswer: (_address, number) => (number === 1 ? '550 5.1.1 marker' : undefined),
        });
        const result = await zoes.sendAllTheSame(await hangingUpAt(test, zoes.zoe, 2));
        expect(result).toMatchObject({
          sent: [],
          // Upstream has no line about the reminder, although it went.
          bounced: [answer, reminder],
          stopped: 'server-unreachable',
          mayHaveGone: 'any',
        });
        expect(result).not.toHaveProperty('stoppedAt');
        expect(zoes.zoe.delivered).toEqual([ALPHA.email, BRAVO.email]);
      });

      it('[failure-contract] stops after three refusals in a row, and names those as refused', async (test) => {
        const brokers = [ALPHA, BRAVO, CHARLIE, broker('Delta'), broker('Echo'), broker('Foxtrot')];
        const { zoe, letters, send } = await personWith(test, brokers);
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'req-',
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          // One in the first call, and three in the second.
          refused: letters.slice(0, 4).map(({ ref }) => ({ ref })),
          stopped: 'interrupted',
          mayHaveGone: 'none',
        });
      });

      it.for([
        [3, undefined],
        [5, undefined],
        // This takes the place of what upstream says about the refusals.
        [5, '502 5.5.2 marker'],
      ] as const)(
        '[failure-contract] sends every first letter in the second try when the mail server refuses %i answers for their text, and ends the connection with "%s"',
        async ([count, quitAnswer], test) => {
          const brokers = Array.from({ length: count + 12 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const { zoe, letters, send, problems } = await personWith(test, brokers);
          for (const letter of letters.slice(0, count)) await zoe.receiveIdDemand(letter);
          await zoe.replaceSmtp({
            limitSubjectsContaining: 'Re: ',
            limitAnswer: '554 5.7.1 marker looks like spam',
            ...(quitAnswer === undefined ? {} : { quitAnswer }),
          });
          const answers = letters
            .slice(0, count)
            .map(({ ref }) => ({ ref, followUp: 'answer-wants_id' }));
          expect(await send()).toEqual({
            ...NOTHING_WENT,
            refused: answers.slice(0, 3),
            stopped: 'interrupted',
            mayHaveGone: 'none',
          });
          expect(zoe.delivered).toEqual([]);
          const { refused, ...result } = await send();
          expect(result).toMatchObject({
            sent: letters.slice(count).map(({ ref }) => ({ ref })),
            bounced: [],
            mayHaveGone: 'none',
          });
          expect(result).not.toHaveProperty('stopped');
          expect(refused).toHaveLength(count);
          expect(refused).toEqual(expect.arrayContaining(answers));
          expect(zoe.delivered).toEqual(brokers.slice(count).map(({ email }) => email));
          expect(problems().slice(2)).toMatchObject([
            { message: 'Sending mail went on after an error', fields: { failure: 'interrupted' } },
            { fields: { sent: 12, bounced: 0, doubtful: 0, refused: count } },
          ]);
        },
      );

      it('[failure-contract] never comes to a letter again that was refused once, behind three answers that are always refused, until those are set aside', async (test) => {
        const {
          zoe,
          letters,
          sendAllTheSame: send,
          gateway,
        } = await personWith(test, [ALPHA, BRAVO, CHARLIE, broker('Delta')]);
        for (const letter of letters.slice(0, 3)) await zoe.receiveIdDemand(letter);
        let asked = 0;
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'Re: ',
          limitAnswer: '554 5.7.1 marker looks like spam',
          recipientAnswer: (address) => {
            if (!address.includes('delta')) return undefined;
            asked += 1;
            return asked === 1 ? '552 5.2.2 marker: mailbox full' : undefined;
          },
        });
        const answers = letters
          .slice(0, 3)
          .map(({ ref }) => ({ ref, followUp: 'answer-wants_id' }));
        const last = { ref: letters[3]?.ref };
        const again = { ...NOTHING_WENT, stopped: 'interrupted', mayHaveGone: 'none' };
        expect(await send()).toEqual({ ...again, refused: answers });
        // It has its turn before two of the answers, and is refused too.
        expect(await send()).toEqual({ ...again, refused: [last, ...answers.slice(0, 2)] });
        for (let press = 3; press < 6; press += 1) {
          expect(await send()).toEqual({ ...again, refused: answers });
        }
        expect(asked).toBe(1);

        const { waiting } = await gateway.readRecord(person);
        for (const letter of waiting.filter(({ followUp }) => followUp !== undefined)) {
          await gateway.setAside(person, letter, NEVER_STOPS);
        }
        expect(await send()).toEqual({ ...NOTHING_WENT, sent: [last], mayHaveGone: 'none' });
      });

      it('[failure-contract] never comes to it either behind three first letters that are always refused, until those are set aside', async (test) => {
        const {
          zoe,
          letters,
          sendAllTheSame: send,
          gateway,
        } = await personWith(test, [ALPHA, BRAVO, CHARLIE, broker('Delta')]);
        let asked = 0;
        await zoe.replaceSmtp({
          recipientAnswer: (address) => {
            const isLast = address.includes('delta');
            if (isLast) asked += 1;
            return isLast && asked > 1 ? undefined : '552 5.2.2 marker: mailbox full';
          },
        });
        const ids = letters.map(({ ref }) => ({ ref }));
        const [three, last] = [ids.slice(0, 3), ids.slice(3)];
        const refused = { ...NOTHING_WENT, mayHaveGone: 'none' };
        // Each has its turn the first time.
        expect(await send()).toEqual({ ...refused, refused: ids });
        for (let press = 2; press < 6; press += 1) {
          expect(await send()).toEqual({ ...refused, refused: three, stopped: 'interrupted' });
        }
        expect(asked).toBe(1);

        for (const letter of (await gateway.readRecord(person)).waiting.slice(0, 3)) {
          await gateway.setAside(person, letter, NEVER_STOPS);
        }
        expect(await send()).toEqual({ ...NOTHING_WENT, sent: last, mayHaveGone: 'none' });
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
      });

      it('[failure-contract] never sends an answer again that may have gone when it was tried once more after a refusal', async (test) => {
        const { zoe, letters, sendAllTheSame } = await personWith(test, [ALPHA, BRAVO, CHARLIE]);
        const [alpha] = letters;
        if (alpha === undefined) throw new Error('Expected a letter');
        await zoe.receiveIdDemand(alpha);
        // It takes the answer in the second call, and the connection is lost right after that.
        await zoe.replaceSmtp({
          recipientAnswer: (_address, number) =>
            number === 1 ? '552 5.2.2 marker: Mailbox full' : undefined,
        });
        expect(await sendAllTheSame(await hangingUpAt(test, zoe, 3))).toEqual({
          ...NOTHING_WENT,
          sent: letters.slice(1).map(({ ref }) => ({ ref })),
          stopped: 'server-unreachable',
          mayHaveGone: 'one',
          stoppedAt: { ref: alpha.ref, followUp: 'answer-wants_id' },
        });
        expect(zoe.delivered).toEqual([BRAVO.email, CHARLIE.email, ALPHA.email]);
      });

      it('[failure-contract] says that one letter may have gone when the connection is lost after it, and sends nothing again', async (test) => {
        const { zoe, letters, send, problems, logger } = await personWith(test, [
          ALPHA,
          BRAVO,
          CHARLIE,
        ]);
        expect(await send(await hangingUpAt(test, zoe, 2))).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          stopped: 'server-unreachable',
          mayHaveGone: 'one',
          stoppedAt: { ref: letters[1]?.ref },
        });
        expect(zoe.delivered).toEqual([ALPHA.email, BRAVO.email]);
        expect(problems()).toMatchObject([
          { message: 'Sending mail stopped', fields: { failure: 'server-unreachable' } },
        ]);
        expect(logger.contains('nothing will be sent twice')).toBe(false);
      });

      it('[failure-contract] says that one letter may have gone when it could not be recorded', async (test) => {
        const { zoe, letters, send, problems, logger } = await personWith(
          test,
          [ALPHA, BRAVO],
          fullAfterLetter,
        );
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          stopped: 'disk-full',
          mayHaveGone: 'one',
          stoppedAt: { ref: letters[0]?.ref },
        });
        expect(zoe.delivered).toEqual([ALPHA.email]);
        expect(problems()).toMatchObject([{ fields: { failure: 'disk-full', code: 28 } }]);
        expect(logger.contains('marker')).toBe(false);
      });

      it.for(['421 4.3.2 marker', '502 5.5.2 marker'] as const)(
        '[failure-contract] says that one letter may have gone when it could not be recorded, also when the mail server then ends the connection with "%s"',
        async (quitAnswer, test) => {
          const { zoe, letters, send, problems, logger } = await personWith(
            test,
            [ALPHA, BRAVO],
            fullAfterLetter,
          );
          await zoe.replaceSmtp({ quitAnswer });
          expect(await send()).toEqual({
            ...NOTHING_WENT,
            stopped: 'disk-full',
            mayHaveGone: 'one',
            stoppedAt: { ref: letters[0]?.ref },
          });
          expect(zoe.delivered).toEqual([ALPHA.email]);
          expect(problems()).toMatchObject([{ fields: { failure: 'disk-full' } }]);
          expect(logger.contains('marker')).toBe(false);
        },
      );

      it('[failure-contract] says that one letter may have gone when upstream was cut off in the middle of it', async (test) => {
        const { zoe, letters, gateway } = await personWith(test, [ALPHA, BRAVO]);
        const controller = new AbortController();
        // Takes everything, and answers nothing any more once it has the first letter.
        const relay = createServer((client) => {
          const server = connect(zoe.smtp.port, zoe.smtp.host);
          client.pipe(server);
          server.on('data', (data) => {
            if (zoe.delivered.length === 0) client.write(data);
            else controller.abort();
          });
          client.on('error', () => server.destroy());
          client.on('close', () => server.destroy());
          server.on('error', () => client.destroy());
        });
        test.onTestFinished(() => {
          relay.close();
        });
        await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
        const { waiting } = await gateway.readRecord(person);
        expect(
          await gateway.sendQueued(
            person,
            sendingBy(zoe, (relay.address() as AddressInfo).port),
            { approved: waiting, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
            heldUntil(controller.signal),
          ),
        ).toEqual({
          ...NOTHING_WENT,
          stopped: 'interrupted',
          mayHaveGone: 'one',
          stoppedAt: { ref: letters[0]?.ref },
        });
        expect(zoe.delivered).toEqual([ALPHA.email]);
      });

      it('[failure-contract] stops at a sending limit, with that letter not gone', async (test) => {
        const { zoe, letters, send } = await personWith(test, [ALPHA, BRAVO]);
        await zoe.replaceSmtp({ limitSubjectsContaining: letters[1]?.ref ?? '' });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          stopped: 'sending-limit',
          mayHaveGone: 'none',
          stoppedAt: { ref: letters[1]?.ref },
        });
      });

      it('[failure-contract] does not call it a sending limit when the mail server only postpones one address, and the others go once that letter is off the queue', async (test) => {
        const { zoe, letters, send, gateway, logger } = await personWith(test, [
          ALPHA,
          BRAVO,
          CHARLIE,
        ]);
        const bravo = letters[1]?.ref ?? '';
        await zoe.replaceSmtp({
          recipientAnswer: (address) =>
            address === BRAVO.email
              ? '450 4.1.2 marker: Recipient address rejected: Domain not found'
              : undefined,
        });
        const atBravo = {
          stopped: 'refused-for-now',
          mayHaveGone: 'none',
          stoppedAt: { ref: bravo },
        };
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          ...atBravo,
        });
        expect(await send()).toEqual({ ...NOTHING_WENT, ...atBravo });
        const letter = (await gateway.readRecord(person)).waiting.find(({ ref }) => ref === bravo);
        if (letter === undefined) throw new Error('Expected the letter');
        await gateway.setAside(person, letter, NEVER_STOPS);
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[2]?.ref }],
          mayHaveGone: 'none',
        });
        expect(logger.contains('marker')).toBe(false);
      });

      it.for([
        ['454 4.7.0 Temporary authentication failure', 'sending-limit'],
        ['421 4.7.0 Try again later', 'sending-limit'],
        ['550 5.7.0 Too many login attempts, try again later', 'sending-limit'],
        ['534 5.7.9 Application-specific password required', 'wrong-password'],
        ['535 5.7.8 Not accepted', 'wrong-password'],
      ] as const)(
        '[failure-contract] a login that gets "%s" stops with %s',
        async ([loginAnswer, stopped], test) => {
          const { zoe, send } = await personWith(test, [ALPHA]);
          await zoe.replaceSmtp({ loginAnswer });
          expect(await send()).toEqual({ ...NOTHING_WENT, stopped, mayHaveGone: 'none' });
        },
      );

      it('[failure-contract] stops at an address that the mail server cannot take, and the others go once that letter is off the queue', async (test) => {
        const { zoe, letters, send, gateway } = await personWith(test, [ALPHA, BRAVO, CHARLIE]);
        const bravo = letters[1]?.ref ?? '';
        zoe.editState(({ requests, brokers }) => {
          Object.assign(brokers[String(requests[bravo]?.['broker'])] ?? {}, {
            email: 'datenschütz@bravo.example.org',
          });
        });
        const stopped = 'address-not-supported';
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          stopped,
          mayHaveGone: 'none',
          stoppedAt: { ref: bravo },
        });
        // Upstream comes to it again each time.
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          stopped,
          mayHaveGone: 'none',
          stoppedAt: { ref: bravo },
        });
        const letter = (await gateway.readRecord(person)).waiting.find(({ ref }) => ref === bravo);
        if (letter === undefined) throw new Error('Expected the letter');
        await gateway.setAside(person, letter, NEVER_STOPS);
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[2]?.ref }],
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual([ALPHA.email, CHARLIE.email]);
      });

      it('[failure-contract] says when another run holds the folder, and changes nothing', async (test) => {
        const { zoe, gateway, send } = await personWith(test, [ALPHA]);
        await zoe.addBroker(BRAVO);
        const letters = zoe.start('letters');
        await vi.waitFor(() => {
          expect(letters.output()).toContain('Write to them anyway? (y/N)');
        }, 10_000);
        const before = zoe.savedState;
        expect(await send()).toEqual({ ...NOTHING_WENT, stopped: 'busy', mayHaveGone: 'none' });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'busy',
        });
        expect(zoe.savedState).toBe(before);
        expect(zoe.delivered).toEqual([]);
        letters.closeInput();
        await letters.finished;
      });

      it('[failure-contract] says when it does not trust the mail server, and gives it no password', async (test) => {
        const { zoe, gateway, send } = await personWith(test, [ALPHA]);
        // The certificates of others.
        const { certificates } = await Person.create(upstream, test.onTestFinished);
        writeFileSync(zoe.certificates, readFileSync(certificates));
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          stopped: 'bad-certificate',
          mayHaveGone: 'none',
        });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'bad-certificate',
        });
        expect(zoe.delivered).toEqual([]);
      });

      it('[mail-contract] keeps nothing of a read that could not be saved, and reads the same mail the next time', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA], fullAfterMail);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        const before = zoe.savedState;
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'disk-full',
        });
        expect(zoe.savedState).toBe(before);
        expect(await zoe.checkInbox()).toMatchObject({ replies: [{ ref, kind: 'received' }] });
      });

      it('[mail-contract] tells of a reply that upstream recorded but left out of its answer, because it could not write the draft', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA], fullOnce);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        const body = 'Please send a copy of your government-issued photo ID.';
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          replies: [{ ref, kind: 'wants_id' }],
        });
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
        // It is read by now, so no later look tells of it.
        expect(await zoe.checkInbox()).toMatchObject({ new_replies: 0 });
      });

      it('[mail-contract] says for how much mail it was cut off after upstream had counted it as read', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA], killedAfterReading);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        zoe.receive({ from: ALPHA.email, subject: 'Hello', body: 'Marker.' });
        zoe.receive({ from: 'other@example.net', subject: `Re: ${ref}`, body: 'We received it.' });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          replies: [{ ref, kind: 'received' }],
          unconfirmed: [{}, {}],
          stopped: 'mailbox-not-read',
        });
        // No later look tells of them.
        expect(await zoe.checkInbox()).toMatchObject({ new_replies: 0 });
      });

      it('[failure-contract] has the record from before again when upstream was killed with half of the new one saved, and all goes on from there', async (test) => {
        const { zoe, gateway, letters, problems } = await personWith(
          test,
          [ALPHA, BRAVO],
          killedWithHalfSaved,
        );
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        const before = zoe.savedState;
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'record-put-back',
        });
        expect(zoe.savedState).toBe(before);
        expect(readdirSync(dirname(zoe.home)).filter((name) => name.includes('.before'))).toEqual(
          [],
        );
        expect(problems()).toMatchObject([
          { message: 'Upstream job failed' },
          { fields: { problemCode: 'RECORD-01', reason: expect.any(String) as string } },
        ]);

        // Upstream itself takes the record, sends what still waits, and reads the same mail again.
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual([BRAVO.email]);
        expect(await zoe.checkInbox()).toMatchObject({ replies: [{ ref, kind: 'received' }] });
      });

      it('[state-contract] with each save, upstream first keeps the record that it replaces, and a mailbox check saves once', async (test) => {
        const { zoe, gateway, letters, send } = await personWith(test, [ALPHA, BRAVO], savesNoted);
        const saves = join(zoe.home, 'saves');
        /** How often this saves. Each time it is the same two files, in the same order. */
        const savesOf = async (work: () => Promise<unknown>): Promise<number> => {
          let replaced = createHash('sha256').update(zoe.savedState).digest('hex');
          await work();
          const steps = readFileSync(saves, 'utf8').trimEnd().split('\n');
          rmSync(saves);
          for (let at = 0; at < steps.length; at += 2) {
            expect(steps[at]).toBe(`state.bak ${replaced}`);
            expect(steps[at + 1]).toMatch(/^state\.json [0-9a-f]{64}$/);
            replaced = steps[at + 1]?.slice('state.json '.length) ?? '';
          }
          return steps.length / 2;
        };
        // Both begin with `fdb_status`, which saves once. A send saves after each letter, and at its end.
        // The app tries the first letter in a call of its own.
        expect(await savesOf(send)).toBe(1 + (1 + 1) + (1 + 1));
        expect(zoe.delivered).toHaveLength(2);
        const ref = letters[0]?.ref ?? '';
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        zoe.receive({ from: BRAVO.email, subject: 'Hello', body: 'Marker.' });
        const check = () => gateway.readReplies(person, zoe.mailbox, HELD);
        expect(await savesOf(check)).toBe(1 + 1);
        // Also when there is nothing to read.
        expect(await savesOf(check)).toBe(1 + 1);
      });

      it('[failure-contract] keeps the record when upstream was killed between the two files of a save', async (test) => {
        const { zoe, gateway, letters, problems } = await personWith(
          test,
          [ALPHA, BRAVO],
          killedBeforeReplacing,
        );
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        const before = zoe.savedState;
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toEqual({
          ...NOTHING_READ,
          stopped: 'mailbox-not-read',
        });
        expect(zoe.savedState).toBe(before);
        expect(readFileSync(join(zoe.home, 'state.bak'), 'utf8')).toBe(before);
        expect(readdirSync(dirname(zoe.home)).filter((name) => name.includes('.before'))).toEqual(
          [],
        );
        expect(problems()).toMatchObject([{ message: 'Upstream job failed' }]);
        expect(await zoe.checkInbox()).toMatchObject({ replies: [{ ref, kind: 'received' }] });
      });

      it('[failure-contract] does not undo a letter that somebody else sends during a mailbox check, and sends it to nobody twice', async (test) => {
        const { zoe, gateway, letters, problems, send } = await personWith(
          test,
          [ALPHA, BRAVO],
          killedWithHalfSaved,
        );
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        let goOn = (): void => undefined;
        const isFree = new Promise<void>((resolve) => {
          goOn = resolve;
        });
        // The mail server has the letter, and its answer takes a while.
        const port = await relayed(test, zoe, (data, client) => {
          void (zoe.delivered.length === 0 ? Promise.resolve() : isFree).then(() =>
            client.write(data),
          );
        });
        zoe.settings = { FDB_SMTP_PORT: String(port) };
        const before = zoe.savedState;
        let byHand: Promise<unknown> | undefined;
        let asked = 0;
        const confirm = async (): Promise<boolean> => {
          asked += 1;
          if (asked < 2) return true;
          // The copy is there. Now somebody runs upstream by hand, which locks the folder until its end.
          byHand = zoe.call('fdb_send', { accept_warning: 'yes' });
          await vi.waitFor(() => {
            expect(zoe.delivered).toEqual([BRAVO.email]);
          }, 30_000);
          expect(zoe.savedState).toBe(before);
          // By then the check waits for the lock.
          setTimeout(goOn, 1500);
          return true;
        };
        const hold = { stop: NEVER_STOPS, confirm };
        expect(await gateway.readReplies(person, zoe.mailbox, hold)).toEqual({
          ...NOTHING_READ,
          stopped: 'mailbox-not-read',
        });
        expect(await byHand).toMatchObject({ sent: [expect.any(String)] });
        expect(zoe.savedState).not.toBe(before);
        const why = 'not used, because something else has saved the record since it was made';
        expect(problems()).toMatchObject([
          { message: 'Upstream job failed' },
          { fields: { reason: expect.stringContaining(why) as unknown } },
        ]);

        await expect(send()).rejects.toMatchObject({ problem: 'unreadable-record' });
        await expect(
          gateway.sendQueued(
            person,
            zoe.mailbox,
            { approved: [], acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
            HELD,
          ),
        ).rejects.toMatchObject({ problem: 'unreadable-record' });
        expect(zoe.delivered).toEqual([BRAVO.email]);
        // Whoever puts it right finds both: the record that knows of the letter, and the one that does not.
        const kept = readFileSync(join(zoe.home, 'state.bak'), 'utf8');
        const copy = readFileSync(`${zoe.home}.before-check`, 'utf8');
        expect([copy === before, kept === before]).toEqual([true, false]);
      });

      it('[mail-contract] reads the mailboxes that exist, and names those that do not', async (test) => {
        const { zoe, gateway, letters } = await personWith(test, [ALPHA]);
        const ref = letters[0]?.ref ?? '';
        await zoe.call('fdb_mark_sent', { refs: ref });
        zoe.receive({ from: ALPHA.email, subject: `Re: ${ref}`, body: 'We received it.' });
        zoe.receive({ from: 'other@example.net', subject: `Re: ${ref}`, body: 'We received it.' });
        const { mailbox } = zoe;
        const settings = { ...mailbox.settings, mailboxes: ['INBOX', 'Archive'] };
        expect(await gateway.readReplies(person, { ...mailbox, settings }, HELD)).toMatchObject({
          replies: [{ ref, kind: 'received' }],
          unconfirmed: [{ ref }],
          foldersNotFound: ['Archive'],
        });
      });

      it('[isolation-rule-6] the password is in no log entry, no result and no file, whatever happens', async (test) => {
        const { zoe, gateway, letters, send, logger } = await personWith(test, [ALPHA, BRAVO]);
        const marker = 'marker-of-a-wrong-password';
        const wrong = { ...zoe.mailbox, password: new Secret(marker) };
        const right = zoe.mailbox.password.reveal();
        const results: unknown[] = [];
        results.push(await send(wrong), await gateway.readReplies(person, wrong, HELD));
        results.push(await send(), await gateway.readReplies(person, zoe.mailbox, HELD));
        expect(zoe.delivered).toHaveLength(letters.length);
        const files = readdirSync(zoe.home, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));
        expect(files.length).toBeGreaterThan(1);
        for (const secret of [marker, right]) {
          expect(JSON.stringify(results)).not.toContain(secret);
          expect(logger.contains(secret)).toBe(false);
          expect(files.join('\n')).not.toContain(secret);
        }
      });
    },
  );
