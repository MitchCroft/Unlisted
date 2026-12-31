import { writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { checkMailPassword } from '@unlisted/core';
import { FakeImapServer, FakeSmtpServer } from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import type { MailEnvironment } from '../job-environment.js';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  EMAIL,
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
  type PersonOptions,
  type SentLetter,
} from '../person.test-helper.js';

// How upstream reads replies, and what it does when a mail server refuses or disappears
// (docs/research/upstream-findings.md, sections 6, 7 and 9), on the real pinned release: see
// docs/upstream/versioning.md. Interrupted sending is covered beside the MCP client.
const upstreamDirectory = liveUpstreamDirectory('the mailbox contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.net' };
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.net' };
const RECEIVED = 'We have received your request.';
const DELETED = 'Your personal data has been deleted.';
const ID_DEMAND = 'Please send a copy of your government-issued photo ID.';
/** A port that nothing listens on. */
const CLOSED = '1';

/** Prints where and how upstream would read mail, or why it refuses to. It connects to nothing. */
const READ_ENDPOINT = `
import json
from fuck_data_brokers import errors, mailsettings
try:
    answer = mailsettings.endpoint({'email': 'zoe@example.org'}, 'IMAP', {})
except errors.Oops as problem:
    answer = str(problem)
print(json.dumps(answer))
`;

/** Ends upstream when it is about to write an answer that reports replies, as if the app stopped the job. */
const STOP_BEFORE_THE_ANSWER = `
import json, os
write = json.dumps
def dumps(value, *args, **options):
    if isinstance(value, dict) and value.get('new_replies'):
        os._exit(1)
    return write(value, *args, **options)
json.dumps = dumps
`;

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream mailbox (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      // Tests that run side by side have to use their own onTestFinished, not the global one.
      const create = (test: TestContext, options?: PersonOptions): Promise<Person> =>
        Person.create(upstream, test.onTestFinished, options);

      /** A person who has written to Alpha. */
      async function writtenToAlpha(
        test: TestContext,
        profile?: PersonOptions['profile'],
      ): Promise<{ person: Person; letter: SentLetter }> {
        const person = await create(test, {
          brokers: [ALPHA],
          ...(profile === undefined ? {} : { profile }),
        });
        return { person, letter: await person.sendLetter() };
      }

      describe('which mail counts', () => {
        it('acts on a reply that quotes the reference, once, and gives neither its text nor its ID', async (test) => {
          const { person, letter } = await writtenToAlpha(test);
          person.receive({ from: ALPHA.email, subject: `Re: [${letter.ref}]`, body: ID_DEMAND });

          const { replies, ...rest } = await person.checkInbox();
          expect(rest).toMatchObject({ new_replies: 1 });
          expect(replies).toMatchObject([
            { ref: letter.ref, kind: 'wants_id', answer: { kind: 'wants_id' } },
          ]);
          expect(Object.keys(replies[0] ?? {}).sort()).toEqual([
            'answer',
            'broker',
            'kind',
            'meaning',
            'ref',
          ]);
          expect(JSON.stringify(replies)).not.toContain(ID_DEMAND);
          expect(await person.request(letter)).toMatchObject({ state: 'answered' });
          expect(person.smtp.messages).toHaveLength(1);

          expect(await person.checkInbox()).toMatchObject({ new_replies: 0, replies: [] });
          expect(await person.unread()).toBe(1);
        });

        it('acts on a reply that only answers the Message-ID of the letter', async (test) => {
          const { person, letter } = await writtenToAlpha(test);
          person.receive({
            from: ALPHA.email,
            body: DELETED,
            headers: [`In-Reply-To: ${letter.messageId}`],
          });
          expect((await person.checkInbox()).replies).toMatchObject([
            { ref: letter.ref, kind: 'done' },
          ]);
          expect(await person.states([letter])).toEqual(['done']);
        });

        it.for([
          ['the website on the record of the broker', 'privacy@alpha-site.example.com'],
          ['a privacy-request platform', 'support@alpha.zendesk.com'],
        ] as const)('acts on a reply that quotes the reference from %s', async ([, from], test) => {
          const website = 'https://www.alpha-site.example.com';
          const person = await create(test, { brokers: [{ ...ALPHA, website }] });
          const letters = await person.recordLetters();
          person.receive({ from, subject: `Re: [${letters[0]?.ref ?? ''}]`, body: DELETED });
          expect((await person.checkInbox()).replies).toMatchObject([{ kind: 'done' }]);
          expect(await person.states(letters)).toEqual(['done']);
        });

        it.for([
          ['the broker, without a reference', ALPHA.email, false, [], 'unconfirmed'],
          ['someone else, with the reference', 'someone@example.com', true, [], 'stranger'],
          [
            'the broker, but the provider found it forged',
            ALPHA.email,
            true,
            ['Authentication-Results: mx.example.org; dmarc=fail header.from=alpha.example.net'],
            'unconfirmed',
          ],
        ] as const)(
          'lists mail from %s, and changes nothing',
          async ([, from, quoted, headers, kind], test) => {
            const { person, letter } = await writtenToAlpha(test);
            const subject = quoted ? `Re: [${letter.ref}]` : 'Your data';
            person.receive({ from, subject, body: DELETED, headers });
            expect((await person.checkInbox()).replies).toMatchObject([
              { ref: letter.ref, kind, answer: null },
            ]);
            expect(await person.states([letter])).toEqual(['sent']);
          },
        );

        it.for([
          ['believes one from the provider of the person', 'example.org', false, 'bounced'],
          ['believes one with the Message-ID of the letter', 'example.com', true, 'bounced'],
          ['does not believe any other', 'example.com', false, 'sent'],
        ] as const)('bounces: %s', async ([, domain, withId, state], test) => {
          const { person, letter } = await writtenToAlpha(test);
          person.receive({
            from: `mailer-daemon@${domain}`,
            subject: 'Undelivered Mail Returned to Sender',
            body: [
              `Delivery to ${letter.to} failed: user unknown.`,
              `Subject: [${letter.ref}]`,
              ...(withId ? [`Message-ID: ${letter.messageId}`] : []),
            ].join('\n'),
          });
          expect((await person.checkInbox()).replies).toMatchObject([
            { ref: letter.ref, kind: state === 'sent' ? 'unconfirmed' : 'bounced' },
          ]);
          expect(await person.states([letter])).toEqual([state]);
        });

        it('says nothing about other mail, or a copy of a letter sent from an alias', async (test) => {
          const person = await create(test, { brokers: [ALPHA] });
          person.editState((state) => {
            state.profile['alias_domain'] = 'optout.example.com';
          });
          const letter = await person.sendLetter();
          expect(person.smtp.messages[0]?.envelopeFrom).toBe('alpha-synthetic@optout.example.com');
          const copy = { from: 'alpha-synthetic@optout.example.com', body: DELETED };
          person.receive({ ...copy, subject: `[${letter.ref}]` });
          person.receive({ from: 'friend@example.com', body: DELETED });

          expect(await person.checkInbox()).toMatchObject({ new_replies: 0, replies: [] });
          expect(await person.states([letter])).toEqual(['sent']);
        });
      });

      describe('folders', () => {
        // One reply in the inbox and one in the folder that the server marks as junk.
        it.for([
          ['no choice: the inbox and the junk folder', undefined, ['acknowledged', 'done'], []],
          ['only the spam folder: not the inbox', '[Gmail]/Spam', ['sent', 'done'], []],
          ['an empty list: none, without a warning', '', ['sent', 'sent'], []],
          ['both: both', 'INBOX, [Gmail]/Spam', ['acknowledged', 'done'], []],
          [
            'one that does not exist: it is named',
            'INBOX,Nope',
            ['acknowledged', 'sent'],
            ['Nope'],
          ],
        ] as const)('%s', async ([, folders, states, missing], test) => {
          const person = await create(test, { brokers: [ALPHA, BRAVO] });
          const letters = await person.recordLetters();
          const [alpha, bravo] = letters;
          person.receive({ from: ALPHA.email, subject: `[${alpha?.ref ?? ''}]`, body: RECEIVED });
          person.receive(
            { from: BRAVO.email, subject: `[${bravo?.ref ?? ''}]`, body: DELETED },
            person.imap.spamFolder,
          );
          if (folders === '') person.refusedByTheApp = { FDB_IMAP_FOLDERS: folders };
          else if (folders !== undefined) person.settings = { FDB_IMAP_FOLDERS: folders };

          expect((await person.checkInbox()).folders_not_found ?? []).toEqual(missing);
          expect(await person.states(letters)).toEqual(states);
        });

        it('logs in and checks the folders before any letter was sent, and reads no mail', async (test) => {
          const person = await create(test);
          person.receive({ from: ALPHA.email, body: DELETED });
          person.settings = { FDB_IMAP_FOLDERS: 'INBOX,Nope' };
          expect(await person.checkInbox()).toEqual({
            new_replies: 0,
            replies: [],
            folders_not_found: ['Nope'],
          });
          person.settings = { FDB_SMTP_PASS: 'wrong' };
          expect(await person.refusal('fdb_check_inbox')).toContain('Your mailbox said no');
        });
      });

      describe('the port and security mode for reading', () => {
        /**
         * A server that starts without encryption, as Proton Mail Bridge does, in front of the
         * person's mailbox. It keeps every line it is sent before encryption starts.
         */
        async function startTlsServer(
          test: TestContext,
          person: Person,
          answers: 'offers' | 'refuses' | 'does not offer',
        ): Promise<{ port: string; unencrypted: string[] }> {
          const unencrypted: string[] = [];
          const server = createServer((client) => {
            client.on('error', () => client.destroy());
            client.write('* OK Fake IMAP server ready\r\n');
            const read = (data: Buffer): void => {
              const line = data.toString('latin1').trim();
              unencrypted.push(line);
              const [tag = '', command = ''] = line.split(' ');
              if (command === 'STARTTLS' && answers === 'offers') {
                client.off('data', read);
                // The mailbox server expects encryption from the first byte, so it takes over here.
                const mailbox = connect(person.imap.port, person.imap.host);
                mailbox.on('error', () => client.destroy());
                mailbox.on('close', () => client.destroy());
                client.on('close', () => mailbox.destroy());
                client.pipe(mailbox).pipe(client);
                client.write(`${tag} OK Begin TLS now\r\n`);
              } else if (command === 'CAPABILITY') {
                const offer = answers === 'does not offer' ? '' : ' STARTTLS';
                client.write(`* CAPABILITY IMAP4rev1${offer}\r\n${tag} OK done\r\n`);
              } else {
                client.write(`${tag} NO Not now\r\n`);
              }
            };
            client.on('data', read);
          });
          await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
          test.onTestFinished(() => {
            server.close();
          });
          return { port: String((server.address() as AddressInfo).port), unencrypted };
        }

        it('reads a reply over STARTTLS, and sends the login only once it is encrypted', async (test) => {
          const person = await create(test, { brokers: [ALPHA] });
          const letters = await person.recordLetters();
          const subject = `[${letters[0]?.ref ?? ''}]`;
          person.receive({ from: ALPHA.email, subject, body: DELETED });
          const { port, unencrypted } = await startTlsServer(test, person, 'offers');
          person.settings = {
            FDB_IMAP_HOST: 'localhost',
            FDB_IMAP_PORT: port,
            FDB_IMAP_SECURITY: 'starttls',
          };
          expect(await person.checkInbox()).toMatchObject({ new_replies: 1 });
          expect(await person.states(letters)).toEqual(['done']);
          expect(unencrypted.map((line) => line.split(' ')[1])).toEqual(['CAPABILITY', 'STARTTLS']);
        });

        it.for([
          ['does not offer', ['CAPABILITY']],
          ['refuses', ['CAPABILITY', 'STARTTLS']],
        ] as const)(
          'gives up without sending the login when the server %s STARTTLS',
          async ([answers, commands], test) => {
            const person = await create(test);
            const { port, unencrypted } = await startTlsServer(test, person, answers);
            person.settings = {
              FDB_IMAP_HOST: 'localhost',
              FDB_IMAP_PORT: port,
              FDB_IMAP_SECURITY: 'starttls',
            };
            expect(await person.refusal('fdb_check_inbox')).toContain('Your mailbox said no');
            expect(unencrypted.map((line) => line.split(' ')[1])).toEqual(commands);
          },
        );

        it('gives up on STARTTLS without sending the login when the certificate is not trusted', async (test) => {
          const person = await create(test);
          const { port, unencrypted } = await startTlsServer(test, person, 'offers');
          person.settings = {
            FDB_IMAP_HOST: 'localhost',
            FDB_IMAP_PORT: port,
            FDB_IMAP_SECURITY: 'starttls',
            FDB_MAIL_CA_FILE: '',
          };
          // With implicit TLS upstream names the certificate. Here its own clean-up hides the reason.
          expect(await person.refusal('fdb_check_inbox')).toContain('Bad file descriptor');
          expect(unencrypted.map((line) => line.split(' ')[1])).toEqual(['CAPABILITY', 'STARTTLS']);
        });

        it('reads with implicit TLS on the port given, which wins over one in the host', async (test) => {
          const person = await create(test);
          person.settings = {
            FDB_IMAP_HOST: `localhost:${CLOSED}`,
            FDB_IMAP_PORT: String(person.imap.port),
            FDB_IMAP_SECURITY: 'ssl',
          };
          expect(await person.checkInbox()).toMatchObject({ new_replies: 0 });
        });

        const SECURITY = 'FDB_IMAP_SECURITY must be ssl or starttls';
        const PORT = 'FDB_IMAP_PORT must be a port number';
        const HOST = 'Enter the IMAP server name or host:port';
        const IMPLICIT = { port: 993, implicit: true };
        it.for<[Record<string, string>, object | string]>([
          [{}, IMPLICIT],
          [{ FDB_IMAP_PORT: '', FDB_IMAP_SECURITY: '' }, IMPLICIT],
          [{ FDB_IMAP_SECURITY: 'ssl' }, IMPLICIT],
          [{ FDB_IMAP_SECURITY: 'SSL' }, IMPLICIT],
          [{ FDB_IMAP_SECURITY: 'starttls' }, { port: 143, implicit: false }],
          [
            { FDB_IMAP_SECURITY: 'starttls', FDB_IMAP_PORT: '993' },
            { port: 993, implicit: false },
          ],
          // The port never chooses the mode: 143 is still encrypted from the start.
          [{ FDB_IMAP_PORT: '143' }, { port: 143, implicit: true }],
          [{ FDB_IMAP_PORT: '00143' }, { port: 143, implicit: true }],
          [{ FDB_IMAP_SECURITY: 'none' }, SECURITY],
          [{ FDB_IMAP_SECURITY: 'tls' }, SECURITY],
          [{ FDB_IMAP_SECURITY: ' ssl' }, SECURITY],
          [{ FDB_IMAP_SECURITY: 'ssl\n' }, SECURITY],
          [{ FDB_IMAP_PORT: '0' }, PORT],
          [{ FDB_IMAP_PORT: '65536' }, PORT],
          [{ FDB_IMAP_PORT: ' 993' }, PORT],
          [{ FDB_IMAP_PORT: '993\n' }, PORT],
          // The odd spellings of 127.0.0.1 pass as names. The app refuses them.
          [{ FDB_IMAP_HOST: 'imap.example.org:1993' }, { port: 1993, implicit: true }],
          [{ FDB_IMAP_HOST: '127.1' }, { host: '127.1' }],
          [{ FDB_IMAP_HOST: '0177.0.0.1' }, { host: '0177.0.0.1' }],
          [{ FDB_IMAP_HOST: ' LOCALHOST\n' }, { host: 'localhost' }],
          [{ FDB_IMAP_HOST: '[0:0:0:0:0:0:0:1]' }, { host: '::1' }],
          [{ FDB_IMAP_HOST: '::1' }, HOST],
          [{ FDB_IMAP_HOST: 'localhost.' }, HOST],
        ])('upstream itself reads %j as %j', async ([settings, expected]) => {
          // The app refuses most of these before upstream sees them, so upstream is asked directly.
          const answer = await upstream.ask(READ_ENDPOINT, {
            FDB_IMAP_HOST: 'imap.example.org',
            ...settings,
          });
          if (typeof expected === 'string') expect(answer).toContain(expected);
          else expect(answer).toMatchObject(expected);
        });
      });

      describe('reply_only', () => {
        const KNOWN = 'zoe.known@example.com';
        const profile = { email2: KNOWN, reply_only: 'yes' };

        it('is refused without an address that brokers know', async (test) => {
          const person = await create(test);
          const setup = { name: 'Zoë Example', email: EMAIL, place: 'australia' };
          expect(await person.refusal('fdb_setup', { ...setup, reply_only: 'yes' })).toContain(
            'needs the address brokers know',
          );
        });

        it('sends from the new address, names only the known one, and reads the reply', async (test) => {
          const { person, letter } = await writtenToAlpha(test, profile);
          const sent = person.smtp.messages[0];
          expect(sent?.envelopeFrom).toBe(EMAIL);
          expect(sent?.raw).toMatch(new RegExp(`^From: ${EMAIL}\r$`, 'm'));
          const { body } = await person.request(letter);
          expect(body).toContain(`Email address: ${KNOWN}`);
          expect(body).not.toContain(`mail address: ${EMAIL}`);
          expect(body).toContain(`I am writing from ${EMAIL}, an address I use only for`);

          // A search by the new address finds nothing, whatever they hold.
          person.receive({
            from: ALPHA.email,
            subject: `Re: [${letter.ref}]`,
            body: 'We found no data associated with your email address.',
          });
          const [reply] = (await person.checkInbox()).replies;
          expect(reply).toMatchObject({ kind: 'no_record', answer: { kind: 'partial' } });
          expect(reply?.answer?.body).toContain(KNOWN);
          expect(await person.states([letter])).toEqual(['answered']);
        });
      });

      describe('failures', () => {
        it.for<[string, MailEnvironment, string, string]>([
          ['a wrong password', { FDB_SMTP_PASS: 'wrong' }, '535', '[AUTHENTICATIONFAILED]'],
          [
            'a server that is down',
            { FDB_SMTP_PORT: CLOSED, FDB_IMAP_PORT: CLOSED },
            'Connection refused',
            'Connection refused',
          ],
          [
            'a certificate that is not trusted',
            { FDB_MAIL_CA_FILE: '' },
            'certificate verify failed',
            'Could not verify the mail server certificate',
          ],
        ])(
          '%s is refused with a reason, changes nothing, and works again once put right',
          async ([, settings, sending, reading], test) => {
            const person = await create(test, { brokers: [ALPHA, BRAVO] });
            const letters = await person.writeLetters({ limit: '1' });
            const before = person.savedState;
            person.settings = settings;
            expect(await person.refusal('fdb_send', { accept_warning: 'yes' })).toContain(sending);
            expect(await person.refusal('fdb_check_inbox')).toContain(reading);
            expect(person.savedState).toBe(before);
            expect(person.smtp.messages).toEqual([]);

            person.settings = {};
            await person.call('fdb_send', { accept_warning: 'yes' });
            expect(await person.states(letters)).toEqual(['sent']);
            expect(await person.checkInbox()).toMatchObject({ new_replies: 0 });
          },
        );

        it.for([
          [
            'a user name with a letter outside ASCII',
            { FDB_SMTP_USER: 'zo\u00e9@example.org' },
            "'ascii' codec can't encode character",
          ],
          [
            'a user name with an invisible character',
            { FDB_SMTP_USER: 'zoe@example.org\u200b' },
            "'ascii' codec can't encode character",
          ],
          [
            'a password with a letter outside ASCII',
            { FDB_SMTP_PASS: 'synthetic-p\u00e4ss' },
            'That mail password has a character this tool cannot sign in with',
          ],
        ] as const)(
          '%s stops sending and reading before the login',
          async ([, settings, reason], test) => {
            const person = await create(test, { brokers: [ALPHA] });
            await person.writeLetters({ limit: '1' });
            const before = person.savedState;
            person.settings = settings;
            const told = [
              await person.refusal('fdb_send', { accept_warning: 'yes' }),
              await person.refusal('fdb_check_inbox'),
            ];
            expect(told).toEqual([
              expect.stringContaining(reason),
              expect.stringContaining(reason),
            ]);
            // Not even one letter of the password.
            expect(told.join()).not.toMatch(/synthetic-p|\u00e4|xe4/);
            expect(person.smtp.talk.filter((line) => /^auth/i.test(line))).toEqual([]);
            expect(person.savedState).toBe(before);
          },
        );

        it('a password with every sign and a space at each end logs in, and an empty one counts as none', async (test) => {
          const signs = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));
          const password = `${signs.join('')} `;
          expect(checkMailPassword(password)).toEqual({ ok: true });

          const person = await create(test, { brokers: [ALPHA] });
          const login = { username: EMAIL, password };
          const smtp = await FakeSmtpServer.start({ login });
          test.onTestFinished(() => smtp.stop());
          const imap = await FakeImapServer.start({ login });
          test.onTestFinished(() => imap.stop());
          const certificates = join(person.home, '..', 'signs.pem');
          writeFileSync(certificates, smtp.certificatePem + imap.certificatePem);
          const settings: MailEnvironment = {
            FDB_SMTP_PORT: String(smtp.port),
            FDB_IMAP_PORT: String(imap.port),
            FDB_MAIL_CA_FILE: certificates,
          };

          await person.writeLetters({ limit: '1' });
          person.settings = { ...settings, FDB_SMTP_PASS: '' };
          expect(await person.refusal('fdb_send', { accept_warning: 'yes' })).toContain(
            'needs FDB_SMTP_PASS',
          );
          person.settings = { ...settings, FDB_SMTP_PASS: password.trim() };
          expect(await person.refusal('fdb_check_inbox')).toContain('[AUTHENTICATIONFAILED]');

          person.settings = { ...settings, FDB_SMTP_PASS: password };
          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(smtp.messages).toHaveLength(1);
          expect(await person.checkInbox()).toMatchObject({ new_replies: 0 });
        });

        it('a command says what is wrong and exits with 1', async (test) => {
          const { person } = await writtenToAlpha(test);
          person.settings = { FDB_SMTP_PASS: 'wrong' };
          expect(await person.command('inbox')).toEqual({
            code: 1,
            output: expect.stringContaining('It wants an app password') as string,
            elapsedMs: expect.any(Number) as number,
          });
        });

        /** Two replies: the second is long, and the connection fails in the middle of it. */
        async function interruptedRead(
          test: TestContext,
          failure: 'drops' | 'stalls',
          firstReply = DELETED,
        ): Promise<{ person: Person; letters: Letter[]; reconnect: () => void }> {
          const person = await create(test, { brokers: [ALPHA, BRAVO] });
          const letters = await person.recordLetters();
          for (const [index, body] of [
            firstReply,
            `${RECEIVED}\n${`${'x'.repeat(70)}\n`.repeat(6_000)}`,
          ].entries()) {
            const letter = letters[index];
            person.receive({ from: letter?.to ?? '', subject: `[${letter?.ref ?? ''}]`, body });
          }
          const relay = createServer((client) => {
            const server = connect(person.imap.port, person.imap.host);
            let passed = 0;
            client.pipe(server);
            server.on('data', (data) => {
              passed += data.length;
              if (passed < 100_000) client.write(data);
              else if (failure === 'drops') client.destroy();
            });
            client.on('error', () => server.destroy());
            client.on('close', () => server.destroy());
            server.on('error', () => client.destroy());
            server.on('close', () => client.destroy());
          });
          await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
          test.onTestFinished(() => {
            relay.close();
          });
          const { port } = relay.address() as AddressInfo;
          person.settings = { FDB_IMAP_PORT: String(port) };
          return {
            person,
            letters,
            reconnect: () => {
              person.settings = {};
            },
          };
        }

        it.for([
          // Not what happened, but it is what upstream says.
          [
            'drops',
            undefined,
            { message: expect.stringContaining('It wants an app password') as string },
          ],
          // Upstream would wait two minutes for a silent server, so the app's own limit comes first.
          ['stalls', { timeoutMs: 3_000 }, { failure: 'timeout' }],
        ] as const)(
          'a read over a connection that %s keeps nothing over MCP, so the next one reads it all',
          async ([failure, options, error], test) => {
            const { person, letters, reconnect } = await interruptedRead(test, failure);
            const before = person.savedState;
            await expect(person.checkInbox(options)).rejects.toMatchObject(error);
            expect(person.savedState).toBe(before);

            reconnect();
            expect(await person.checkInbox()).toMatchObject({ new_replies: 2 });
            expect(await person.states(letters)).toEqual(['done', 'acknowledged']);
          },
        );

        it('a read that is cut off can leave an answer in the outbox that is not queued', async (test) => {
          const { person, letters, reconnect } = await interruptedRead(test, 'drops', ID_DEMAND);
          const answer = `${letters[0]?.ref ?? ''}-answer-wants_id.eml`;
          const before = person.savedState;
          expect(person.outbox).not.toContain(answer);
          await expect(person.checkInbox()).rejects.toThrow('Your mailbox said no');
          expect(person.savedState).toBe(before);
          expect(person.outbox).toContain(answer);

          reconnect();
          expect(await person.checkInbox()).toMatchObject({ new_replies: 2 });
          expect(person.outbox.filter((file) => file.includes('answer'))).toEqual([answer]);
        });

        it('a job that stops after the save and before the answer has recorded a reply that is never reported', async (test) => {
          const stopping = installUpstream(upstreamDirectory ?? '', STOP_BEFORE_THE_ANSWER);
          test.onTestFinished(stopping.remove);
          const person = await Person.create(stopping, test.onTestFinished, {
            brokers: [ALPHA],
          });
          const letters = await person.recordLetters();
          person.receive({
            from: ALPHA.email,
            subject: `[${letters[0]?.ref ?? ''}]`,
            body: DELETED,
          });
          await expect(person.checkInbox()).rejects.toThrow();
          expect(await person.states(letters)).toEqual(['done']);
          // The answer to this one has no replies in it, so it is let through.
          expect(await person.checkInbox()).toMatchObject({ new_replies: 0, replies: [] });
        });

        it('the inbox command keeps what it read, and never shows it', async (test) => {
          const { person, letters, reconnect } = await interruptedRead(test, 'drops');
          const broken = await person.command('inbox');
          expect(broken.code).toBe(1);
          expect(broken.output).not.toContain(ALPHA.name);
          expect(await person.states(letters)).toEqual(['done', 'sent']);

          reconnect();
          const next = await person.command('inbox');
          expect(next.output).toContain(BRAVO.name);
          expect(next.output).not.toContain(ALPHA.name);
          expect(await person.states(letters)).toEqual(['done', 'acknowledged']);
        });
      });
    },
  );
