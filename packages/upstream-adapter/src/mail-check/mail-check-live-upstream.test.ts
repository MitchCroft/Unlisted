import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import {
  asPersonId,
  Secret,
  type MailboxLogin,
  type SendOptions,
  type UpstreamGateway,
} from '@unlisted/core';
import {
  EVERY_BROKER,
  FakeTimers,
  HELD,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import { installUpstream, Person, type Installation } from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { ANOTHER_NAME, reachableAtAnotherName } from './another-name.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// The check has to ask a mail server what the pinned release will ask it, and to read the answer as that
// does. When a test here fails for a new release, see docs/upstream/versioning.md.
const upstreamDirectory = liveUpstreamDirectory('the test of the check of a mail server', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const ALPHA = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.org' };
const SCRIPT = readFileSync(new URL('./check_sender.py', import.meta.url), 'utf8');

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] the check of a mail server and the pinned release (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;
      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      async function personWith({ onTestFinished }: TestContext): Promise<{
        readonly zoe: Person;
        readonly gateway: UpstreamGateway;
        readonly logger: RecordingLogger;
      }> {
        const zoe = await Person.create(upstream, onTestFinished, { brokers: [ALPHA] });
        await zoe.writeLetters();
        const logger = new RecordingLogger();
        const gateway = new SubprocessUpstreamGateway({
          folders: { open: () => Promise.resolve(zoe.home) },
          client: new UpstreamMcpClient({ command: upstream.mcp, logger }),
          commands: NO_COMMANDS,
          inherited: { PATH: '/usr/bin:/bin' },
          runs: new RecordingRuns(),
          logger,
          mailCertificates: zoe.certificates,
          mailServers: mailServersOnLoopback(),
          mailCheck: upstream.mailCheck(zoe.certificates),
          people: peopleWhoAgreed(person),
          timers: new FakeTimers(),
        });
        return { zoe, gateway, logger };
      }

      const sendAll = async (
        gateway: UpstreamGateway,
        mailbox: MailboxLogin,
        more: Partial<SendOptions> = {},
      ): Promise<unknown> => {
        const { waiting: approved } = await gateway.readRecord(person);
        const options = { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER, ...more };
        return gateway.sendQueued(person, mailbox, options, HELD);
      };

      it.for(['starttls', 'ssl'] as const)(
        'say the same to it until it has answered about the first address, with %s',
        async (security, test) => {
          const { zoe, gateway } = await personWith(test);
          await zoe.replaceSmtp({ security });
          const { mailbox } = zoe;
          const sending = { ...mailbox.settings.sending, security };
          const settings = { ...mailbox.settings, sending };
          expect(await sendAll(gateway, { ...mailbox, settings })).toMatchObject({ sent: [{}] });

          const { talk } = zoe.smtp;
          const second = talk.lastIndexOf('(connected)');
          const [check, letter] = [talk.slice(0, second), talk.slice(second)];
          const untilFirstAnswer = (lines: readonly string[]): readonly string[] =>
            lines.slice(0, lines.findIndex((line) => /^rcpt/i.test(line)) + 1);
          expect(untilFirstAnswer(check).length).toBeGreaterThan(4);
          expect(untilFirstAnswer(check)).toEqual(untilFirstAnswer(letter));
          // After that only upstream says what a letter is.
          const rest = check.slice(untilFirstAnswer(check).length);
          expect(rest.map((line) => line.toUpperCase())).toEqual(['RSET', 'QUIT', '(LEFT)']);
          expect(letter.map((line) => line.toUpperCase())).toContain('DATA');
        },
      );

      it('take the same answers for a limit, for a full mailbox and for a refusal by the rules of the server', async () => {
        const words = [
          '5.7.1 marker',
          '4.7.0 marker',
          'Der Versand ist auf 50 E-Mails pro Stunde begrenzt',
          '5.4.5 Daily sending limit reached',
          '5.7.1 Quota reached',
          '4.7.28 unusual rate of mail',
          '5.7.1 separate',
          '5.7.1 Too many recipients',
          '5.7.1 size exceeds',
          '4.7.1 please try again later',
          '5.7.0 temporary problem',
          'throttled',
          '5.2.2 mailbox full',
          '4.2.2 over quota',
          '5.2.2 Submission quota exceeded',
          '5.2.2 sending quota',
          '5.2.2 at this rate',
          '15.2.2 marker',
          'marker\n  5.2.2 marker',
          `${'marker '.repeat(60)}5.2.2`,
          `${'marker '.repeat(60)}limit`,
          'd\u00e9passement: LIMIT',
          '',
          'Sender address rejected: not owned by user',
          'Sender verify failed',
          'Sender denied',
          'sender ok, recipient unknown',
          'Relay access denied',
          'relaying denied',
          'we do not relay',
          'You may not send as this sender',
          '5.1.7 marker',
          '5.1.8 marker',
          '5.1.1 marker',
          '5.1.10 marker',
          '#5.7.1 marker',
          '5.7.1 marker: User unknown',
          '5.7.1 Relay access denied: user unknown',
          '5.7.1 No such user here',
          '5.7.1 mailbox unavailable',
          '5.7.1 recipient does not exist',
          '5.7.1 Recipient address rejected: Access denied',
          '5.7.26 unauthenticated',
          'marker 5.7.1',
          'marker\n  5.7.1 marker',
          `${'marker '.repeat(60)}5.7.1`,
          `${'marker '.repeat(60)}Relay access denied`,
          `5.7.1 ${'marker '.repeat(60)}user unknown`,
        ];
        const answers = [250, 251, 354, 421, 450, 499, 500, 550, 552, 600].flatMap((code) =>
          words.map((text) => [code, text] as const),
        );
        const told = await upstream.ask(`
import json, types
from fuck_data_brokers import outbound
check = types.ModuleType('check')
exec(${JSON.stringify(SCRIPT)}, check.__dict__)
differ, seen = [], set()
for code, text in json.loads(${JSON.stringify(JSON.stringify(answers))}):
    answer = (code, text.encode())
    ours = check.in_numbers(*answer)
    theirs = (outbound.mailbox_full(answer), outbound.sending_limit(answer), outbound.not_the_address(answer))
    seen.add(theirs)
    if (ours['full'], ours['limit'], ours['by_rules']) != theirs:
        differ.append([code, text])
print(json.dumps({'differ': differ, 'seen': len(seen)}))
`);
        expect(told).toEqual({ differ: [], seen: 4 });
      });

      // It waits a minute for each answer, which is too long for a test, so the connection is made up.
      it('takes a server that is silent during the sign-in for slow, and not for one that hangs up', async () => {
        const told = await upstream.ask(`
import json, smtplib, types
from unittest import mock
check = types.ModuleType('check')
exec(${JSON.stringify(SCRIPT)}, check.__dict__)
kinds = []
for heard in (TimeoutError('timed out'), [b'']):
    server = smtplib.SMTP()
    server.sock = mock.Mock()
    server.file = mock.Mock(readline=mock.Mock(side_effect=heard))
    try:
        server.docmd('AUTH', 'PLAIN marker')
    except smtplib.SMTPServerDisconnected as error:
        kinds.append(check.failure_of(error, 'login')['kind'])
print(json.dumps({'kinds': kinds}))
`);
        expect(told).toEqual({ kinds: ['slow', 'lost'] });
      });

      it.for(['starttls', 'ssl'] as const)(
        'both refuse a server with a trusted certificate for another name, and give it no password, with %s',
        async (security, test) => {
          const { zoe, gateway } = await personWith(test);
          await zoe.replaceSmtp({ security });
          const { settings, password } = zoe.mailbox;
          const port = await reachableAtAnotherName(zoe.smtp.port, test.onTestFinished);
          const sending = { host: ANOTHER_NAME, port, security };
          const mailbox = { settings: { ...settings, sending }, password };
          for (const [sendAllTheSame, connections] of [
            [false, 1],
            [true, 2],
          ] as const) {
            expect(await sendAll(gateway, mailbox, { sendAllTheSame })).toMatchObject({
              sent: [],
              stopped: 'bad-certificate',
              mayHaveGone: 'none',
            });
            const { talk } = zoe.smtp;
            expect(talk.filter((line) => line === '(connected)')).toHaveLength(connections);
            expect(talk.filter((line) => /^auth/i.test(line))).toEqual([]);
          }
        },
      );

      it.for([
        [1, 'server-unreachable', 'MAILBOX-03', 'most likely because of a wrong password'],
        [2, 'wrong-password', 'MAILBOX-02', 'refused the login'],
      ] as const)(
        'end a send with a wrong password at a server that hangs up at the login number %i, and every letter waits',
        async ([hangUpAtLogin, stopped, problemCode, words], test) => {
          const { zoe, gateway, logger } = await personWith(test);
          await zoe.replaceSmtp({ hangUpAtLogin });
          const { waiting } = await gateway.readRecord(person);
          const marker = 'synthetic-marker-wrong-password';
          const mailbox = { ...zoe.mailbox, password: new Secret(marker) };
          const result = await sendAll(gateway, mailbox);
          expect(result).toMatchObject({ sent: [], bounced: [], stopped, mayHaveGone: 'none' });
          expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
          // Upstream was not started, so the password was tried no more often than that.
          expect(zoe.smtp.talk.filter((line) => /^auth/i.test(line))).toHaveLength(hangUpAtLogin);
          const entries = JSON.stringify(logger.entries);
          expect(entries).toContain(words);
          expect(entries).toContain(problemCode);
          expect(entries + JSON.stringify(result)).not.toContain(marker);
        },
      );

      it('both refuse the server that takes no passwords, without a connection', async (test) => {
        const { zoe, gateway } = await personWith(test);
        const { settings, password } = zoe.mailbox;
        const outlook = await upstream.ask(`
import json
from fuck_data_brokers import mailsettings
print(json.dumps(mailsettings.FREE_MAIL['outlook.com']))
`);
        const sending = { ...settings.sending, host: String(outlook), port: 587 };
        const mailbox = { settings: { ...settings, sending }, password };
        const refused = { sent: [], stopped: 'server-unreachable', mayHaveGone: 'none' };
        const reasons: unknown[] = [];
        for (const sendAllTheSame of [false, true]) {
          const { waiting: approved } = await gateway.readRecord(person);
          const options = {
            approved,
            acceptFirstLetterWarning: true,
            chosen: EVERY_BROKER,
            sendAllTheSame,
          };
          reasons.push(await gateway.sendQueued(person, mailbox, options, HELD));
        }
        expect(reasons).toMatchObject([refused, refused]);
      });
    },
  );
