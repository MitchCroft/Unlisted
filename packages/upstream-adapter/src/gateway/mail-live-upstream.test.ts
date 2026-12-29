import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  Secret,
  type MailboxLogin,
  type SendResult,
  type UpstreamGateway,
} from '@unlisted/core';
import { HELD, heldUntil, NEVER_STOPS, RecordingLogger } from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient, upstreamMcpCommand } from '../mcp/index.js';
import {
  diskFullAfter,
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';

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

const NOTHING_WENT = { sent: [], bounced: [], refused: [], heldForConsent: 0 } as const;
const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] mail on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: 120_000 },
    () => {
      let upstream: Installation;
      let fullAfterLetter: Installation;
      let fullAfterMail: Installation;
      let fullOnce: Installation;

      beforeAll(() => {
        const directory = upstreamDirectory ?? '';
        upstream = installUpstream(directory, FAST);
        fullAfterLetter = installUpstream(
          directory,
          FAST + diskFullAfter('smtplib.SMTP', 'sendmail'),
        );
        fullAfterMail = installUpstream(directory, FAST + diskFullAfter('imaplib.IMAP4', 'login'));
        fullOnce = installUpstream(directory, FAST + diskFullAfter('imaplib.IMAP4', 'login', 1));
      });
      afterAll(() => {
        for (const { remove } of [upstream, fullAfterLetter, fullAfterMail, fullOnce]) remove();
      });

      interface Zoe {
        readonly zoe: Person;
        readonly letters: readonly Letter[];
        readonly gateway: UpstreamGateway;
        readonly logger: RecordingLogger;
        readonly send: (mailbox?: MailboxLogin) => Promise<SendResult>;
        /** The entries that say what went wrong. */
        readonly problems: () => unknown[];
      }

      async function personWith(
        { onTestFinished }: TestContext,
        brokers: readonly Broker[],
        { python } = upstream,
      ): Promise<Zoe> {
        const zoe = await Person.create(upstream.python, onTestFinished, { brokers });
        const letters = await zoe.writeLetters();
        const logger = new RecordingLogger();
        const gateway = new SubprocessUpstreamGateway({
          folders: { open: () => Promise.resolve(zoe.home) },
          client: new UpstreamMcpClient({ command: upstreamMcpCommand(python), logger }),
          inherited: { PATH: '/usr/bin:/bin' },
          logger,
          mailCertificates: zoe.certificates,
        });
        return {
          zoe,
          letters,
          gateway,
          logger,
          send: async (mailbox = zoe.mailbox) => {
            const { waiting } = await gateway.readRecord(person);
            const options = { approved: waiting, acceptFirstLetterWarning: true };
            return gateway.sendQueued(person, mailbox, options, HELD);
          },
          problems: () => logger.entries.filter(({ level }) => level !== 'info'),
        };
      }

      const sendingBy = (zoe: Person, port: number): MailboxLogin => ({
        ...zoe.mailbox,
        settings: { ...zoe.mailbox.settings, sending: { ...zoe.mailbox.settings.sending, port } },
      });

      /** Beside an answer. Upstream takes the answer away whenever a letter goes again, so this edits. */
      const letterWaitsAgain = (zoe: Person, ref: string): void => {
        zoe.editState(({ requests }) => {
          Object.assign(requests[ref] ?? {}, { state: 'draft' });
        });
      };

      /** Hangs up in place of passing on the answer to the letter with this number. */
      async function hangingUpAt(
        { onTestFinished }: TestContext,
        zoe: Person,
        number: number,
      ): Promise<MailboxLogin> {
        const relay = createServer((client) => {
          const server = connect(zoe.smtp.port, zoe.smtp.host);
          client.pipe(server);
          server.on('data', (data) => {
            if (zoe.delivered.length < number) client.write(data);
            else client.destroy();
          });
          client.on('error', () => server.destroy());
          client.on('close', () => server.destroy());
          server.on('error', () => client.destroy());
        });
        onTestFinished(() => {
          relay.close();
        });
        await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
        return sendingBy(zoe, (relay.address() as AddressInfo).port);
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

      it('[failure-contract] stops after three refusals in a row, and names those as refused', async (test) => {
        const brokers = [ALPHA, BRAVO, CHARLIE, broker('Delta')];
        const { zoe, letters, send } = await personWith(test, brokers);
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'req-',
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          refused: letters.slice(0, 3).map(({ ref }) => ({ ref })),
          stopped: 'interrupted',
          mayHaveGone: 'none',
        });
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
            { approved: waiting, acceptFirstLetterWarning: true },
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
        const { certificates } = await Person.create(upstream.python, test.onTestFinished);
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
