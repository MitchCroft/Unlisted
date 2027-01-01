import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { Secret, type MailboxLogin, type MailCheckAnswer } from '@unlisted/core';
import {
  createSelfSignedCertificate,
  FakeSmtpServer,
  NEVER_STOPS,
  type SmtpTestServerOptions,
} from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mailVariables } from '../gateway/mail-variables.js';
import { buildJobEnvironment } from '../job-environment.js';
import { upstreamCommand } from '../sandbox/index.js';
import { runToEnd } from '../sandbox/run-to-end.js';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import { ANOTHER_NAME, reachableAtAnotherName } from './another-name.test-helper.js';
import { SubprocessMailCheck, type MailCheckParts } from './subprocess-mail-check.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';

const machine = await sandboxOnThisMachine();

const FROM = 'zoe@example.org';
const PASSWORD = 'synthetic-marker-password';
const address = (number: number): string => `privacy@broker-${String(number)}.example.org`;
const TO = [1, 2, 3, 4, 5, 6].map(address);
const LOGIN = `AUTH PLAIN ${Buffer.from(`\0${FROM}\0${PASSWORD}`).toString('base64')}`;

/** Of a server that no test asks. */
const OTHER_CERTIFICATE = createSelfSignedCertificate().certificatePem;

let root: string;
/** Where the check makes its folder. */
let temporary: string;
let certificates: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-check-test-')));
  temporary = join(root, 'temporary');
  mkdirSync(temporary, { mode: 0o700 });
  mkdirSync(join(root, 'package'));
  certificates = join(root, 'certificates.pem');
  writeFileSync(certificates, OTHER_CERTIFICATE);
});
afterEach(() => {
  rmSync(root, { recursive: true });
});

/** What the server heard, with each command in capitals: smtplib writes most of them in small letters. */
const talkOf = (server: FakeSmtpServer): string[] =>
  server.talk.map((line) =>
    line.replace(/^[a-z]+(?: (?:from|to):)?/, (words) => words.toUpperCase()),
  );

const mailCheck = (more: Partial<MailCheckParts> = {}): SubprocessMailCheck =>
  new SubprocessMailCheck({
    upstream: {
      python: machine?.python ?? '',
      packageFolder: join(root, 'package'),
      ownPorts: [],
      acceptWeaker: false,
      strict: true,
    },
    inherited: {},
    certificates,
    mailServers: mailServersOnLoopback(),
    temporaryFolder: temporary,
    ...more,
  });

const mailboxAt = (
  port: number,
  security: 'ssl' | 'starttls' = 'starttls',
  host = 'localhost',
): MailboxLogin => ({
  settings: {
    username: FROM,
    sending: { host, port, security },
    reading: { host: 'mail.example.org', port: 993, security: 'ssl' },
  },
  password: new Secret(PASSWORD),
});

async function serverWith(options: SmtpTestServerOptions = {}): Promise<FakeSmtpServer> {
  const server = await FakeSmtpServer.start({
    login: { username: FROM, password: PASSWORD },
    ...options,
  });
  onTestFinished(() => server.stop());
  writeFileSync(certificates, server.certificatePem);
  return server;
}

/** Anything that speaks first and listens to nothing. */
async function rawServer(speak: (socket: Socket) => void): Promise<number> {
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    speak(socket);
  });
  const sockets = new Set<Socket>();
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const ask = (
  server: FakeSmtpServer | number,
  to: readonly string[] = TO,
  more: Partial<MailCheckParts> = {},
): Promise<MailCheckAnswer> =>
  mailCheck(more).ask(
    mailboxAt(typeof server === 'number' ? server : server.port),
    { from: FROM, to },
    NEVER_STOPS,
  );

/** Lets other work of this process go on for a moment, also while the timers are made up. */
const breathe = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** The command lines of all checks that run now. */
const running = (): string[] =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map((id) => {
      try {
        return readFileSync(`/proc/${id}/cmdline`, 'utf8');
      } catch {
        return '';
      }
    })
    .filter((line) => line.includes('check_sender.py') && line.includes(root));

describe.skipIf(!machine?.landlock)(
  '[failure-contract] asking a mail server before anything is sent',
  { timeout: 60_000 },
  () => {
    it.each(['starttls', 'ssl'] as const)(
      'signs in with %s, names the sender and one address, and leaves without a letter',
      async (security) => {
        const server = await serverWith({ security });
        const question = { from: FROM, to: TO };
        expect(
          await mailCheck().ask(mailboxAt(server.port, security), question, NEVER_STOPS),
        ).toEqual({ outcome: 'taken', refused: [], leftOut: 0 });
        expect(talkOf(server)).toEqual([
          '(connected)',
          ...(security === 'ssl' ? [] : ['EHLO localhost', 'STARTTLS']),
          'EHLO localhost',
          LOGIN,
          `MAIL FROM:<${FROM}>`,
          `RCPT TO:<${TO[0] ?? ''}>`,
          'RSET',
          'QUIT',
          '(left)',
        ]);
        expect(server.messages).toEqual([]);
      },
    );

    it('asks about nobody when the sender is refused', async () => {
      const server = await serverWith({ senderAnswer: '553 5.7.1 marker: not owned by user' });
      const answer = await ask(server);
      expect(answer).toMatchObject({ outcome: 'stopped', problem: 'sender-refused', code: 553 });
      expect(JSON.stringify(answer)).not.toContain('marker');
      expect(talkOf(server).filter((line) => line.startsWith('RCPT'))).toEqual([]);
      expect(talkOf(server).slice(-3)).toEqual(['RSET', 'QUIT', '(left)']);
    });

    it('asks about the next address when one is refused, and about no more than five', async () => {
      for (const [taken, asked] of [
        [5, 5],
        [6, 5],
      ] as const) {
        const server = await serverWith({
          recipientAnswer: (_address, number) =>
            number < taken ? '550 5.1.1 marker: no such user' : undefined,
        });
        const answer = await ask(server);
        expect(answer).toMatchObject(
          taken === 5
            ? { outcome: 'taken', refused: TO.slice(0, 4) }
            : { problem: 'addresses-refused', refused: TO.slice(0, 5), code: 550 },
        );
        expect(JSON.stringify(answer)).not.toContain('marker');
        expect(talkOf(server).filter((line) => line.startsWith('RCPT'))).toHaveLength(asked);
        expect(talkOf(server)).not.toContain('DATA');
      }
    });

    it('says that the mail server refuses, also when it hangs up after that', async () => {
      const server = await serverWith({ recipientAnswer: () => '550 5.1.1 marker: no such user' });
      // Passes on everything up to the first refusal, and then ends the connection.
      const port = await rawServer((client) => {
        const behind = connect(server.port, server.host);
        client.pipe(behind);
        client.on('close', () => behind.destroy());
        behind.on('error', () => undefined);
        behind.on('data', (data) => {
          const isLast = talkOf(server).some((line) => line.startsWith('RCPT'));
          if (isLast) client.end(data);
          else client.write(data);
        });
      });
      const [first] = TO;
      expect(await ask(port)).toMatchObject({
        problem: 'addresses-refused',
        code: 550,
        refused: [first],
      });
    });

    it('asks no more once the mail server says that it is closing', async () => {
      const server = await serverWith({ recipientAnswer: () => '421 4.7.0 marker: slow down' });
      expect(await ask(server)).toMatchObject({ problem: 'refused-for-now', code: 421 });
      expect(talkOf(server).filter((line) => line.startsWith('RCPT'))).toHaveLength(1);
    });

    it.each([
      ['552 5.2.2 marker: mailbox full', { outcome: 'taken', refused: [] }],
      ['552 5.2.2 marker: submission quota', { problem: 'sending-limit' }],
      ['521 marker: Versand auf 50 begrenzt', { problem: 'sending-limit' }],
      ['450 4.1.2 marker: Domain not found', { problem: 'refused-for-now' }],
      ['450 4.7.0 marker: try again later', { problem: 'refused-for-now' }],
      ['252 2.0.0 marker', { problem: 'addresses-refused', code: 252 }],
      ['354 marker', { problem: 'sender-not-checked' }],
      ['553 5.7.1 marker: Sender address rejected', { problem: 'sender-refused', refused: [] }],
      ['553 marker: Sender address rejected', { problem: 'sender-refused', refused: [] }],
      ['550 #5.7.1 marker', { problem: 'sender-refused', refused: [] }],
      ['550 5.1.7 marker', { problem: 'sender-refused', refused: [] }],
      ['550 5.7.1 marker: User unknown', { problem: 'addresses-refused', refused: TO.slice(0, 5) }],
    ] as const)('understands "%s"', async (words, means) => {
      const answer = await ask(await serverWith({ recipientAnswer: () => words }));
      expect(answer).toMatchObject(means);
      expect(JSON.stringify(answer)).not.toContain('marker');
    });

    it('leaves out addresses with special characters, says how many, and asks about the next', async () => {
      const server = await serverWith();
      const odd = ['datenschütz@example.org', 'a@example.org>\r\nDATA'];
      expect(await ask(server, [...odd, address(1)])).toEqual({
        outcome: 'taken',
        refused: [],
        leftOut: 2,
      });
      expect(talkOf(server).filter((line) => line.startsWith('RCPT'))).toEqual([
        `RCPT TO:<${address(1)}>`,
      ]);
      // With no other one, it says at least whether the sender is refused.
      expect(await ask(server, odd)).toEqual({ outcome: 'taken', refused: [], leftOut: 2 });
      const strict = await serverWith({ senderAnswer: '550 5.7.1 marker' });
      expect(await ask(strict, odd)).toMatchObject({ problem: 'sender-refused', leftOut: 2 });
    });

    it('asks nothing when the address of the sender has special characters', async () => {
      const server = await serverWith();
      const answer = await mailCheck().ask(
        mailboxAt(server.port),
        { from: 'zoë@example.org', to: TO },
        NEVER_STOPS,
      );
      expect(answer).toMatchObject({ outcome: 'not-asked' });
      expect(JSON.stringify(answer)).not.toContain('zoë');
      expect(talkOf(server)).toEqual([]);
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[mail-connection] a mail server that the check does not get through to',
  { timeout: 60_000 },
  () => {
    it.each([
      ['535 5.7.8 marker: not accepted', 535],
      ['530 5.7.0 marker: sign in first', 530],
      ['550 5.7.1 marker: account closed', 550],
    ] as const)('refuses the login with "%s"', async (loginAnswer, code) => {
      const server = await serverWith({ loginAnswer });
      const answer = await ask(server, [FROM]);
      expect(answer).toMatchObject({ problem: 'wrong-password', code });
      expect(talkOf(server).filter((line) => line.startsWith('MAIL'))).toEqual([]);
      expect(talkOf(server).slice(-2)).toEqual(['QUIT', '(left)']);
    });

    const WRONG = 'synthetic-marker-wrong-password';
    const askWith = (server: FakeSmtpServer | number, security: 'ssl' | 'starttls') => {
      const mailbox = mailboxAt(typeof server === 'number' ? server : server.port, security);
      const question = { from: FROM, to: TO };
      return mailCheck().ask({ ...mailbox, password: new Secret(WRONG) }, question, NEVER_STOPS);
    };
    const triesAt = (server: FakeSmtpServer): string[] =>
      talkOf(server).flatMap((line) => (/^AUTH (\S+)/.exec(line) ?? []).slice(1));
    const HUNG_UP = {
      problem: 'server-unreachable',
      reason: 'the mail server hung up during the sign-in, most likely because of a wrong password',
    };

    it.each(['starttls', 'ssl'] as const)(
      'refuses the password, and hangs up at the second way to sign in, with %s',
      async (security) => {
        const server = await serverWith({ security, hangUpAtLogin: 2 });
        const answer = await askWith(server, security);
        expect(answer).toMatchObject({ problem: 'wrong-password', code: 535, refused: [] });
        expect(JSON.stringify(answer)).not.toContain('synthetic');
        // Each way once: more wrong passwords can lock an account.
        expect(triesAt(server)).toEqual(['PLAIN', 'LOGIN']);
        expect(talkOf(server).filter((line) => line === '(connected)')).toHaveLength(1);
      },
    );

    it.each(['starttls', 'ssl'] as const)(
      'hangs up when it gets a wrong password, without a refusal, with %s',
      async (security) => {
        const server = await serverWith({ security, hangUpAtLogin: 1 });
        const answer = await askWith(server, security);
        expect(answer).toMatchObject(HUNG_UP);
        expect(JSON.stringify(answer)).not.toContain('synthetic');
        expect(triesAt(server)).toEqual(['PLAIN']);
        expect(talkOf(server).filter((line) => line === '(connected)')).toHaveLength(1);
      },
    );

    const NAME = Buffer.from(FROM).toString('base64');
    const UNKNOWN = '504 5.5.4 marker';
    const ASKS_ON = `334 ${Buffer.from('marker').toString('base64')}`;
    const offers = (ways: string): string => `250-marker\r\n250 AUTH ${ways}`;
    it.each([
      ['before the sign-in', [], false, ['ehlo localhost']],
      ['after the username, with LOGIN', [offers('LOGIN')], false, [`AUTH LOGIN ${NAME}`]],
      ['after the name of the way, with CRAM-MD5', [offers('CRAM-MD5')], false, ['AUTH CRAM-MD5']],
      [
        'after the username, when it did not know PLAIN',
        [offers('PLAIN LOGIN'), UNKNOWN],
        false,
        [expect.stringMatching(/^AUTH PLAIN \S+$/), `AUTH LOGIN ${NAME}`],
      ],
      [
        'after the password, with PLAIN',
        [offers('PLAIN')],
        true,
        [expect.stringMatching(/^AUTH PLAIN \S+$/)],
      ],
      [
        'after the password, with LOGIN',
        [offers('LOGIN'), ASKS_ON],
        true,
        [`AUTH LOGIN ${NAME}`, Buffer.from(WRONG).toString('base64')],
      ],
      [
        'after what is made from the password, with CRAM-MD5',
        [offers('CRAM-MD5'), ASKS_ON],
        true,
        ['AUTH CRAM-MD5', expect.stringMatching(/^\S+$/)],
      ],
    ] as const)('hangs up %s', async (_, answers, isBlamed, last) => {
      const { certificatePem, privateKeyPem } = createSelfSignedCertificate();
      writeFileSync(certificates, certificatePem);
      const heard: string[] = [];
      const port = await rawServer((socket) => {
        const encrypted = new TLSSocket(socket, {
          isServer: true,
          cert: certificatePem,
          key: privateKeyPem,
        });
        encrypted.on('error', () => undefined);
        encrypted.write('220 marker\r\n');
        encrypted.on('data', (data: Buffer) => {
          const next = answers[heard.length];
          heard.push(String(data).trimEnd());
          if (next === undefined) encrypted.end();
          else encrypted.write(`${next}\r\n`);
        });
      });
      const answer = await askWith(port, 'ssl');
      expect(heard).toHaveLength(answers.length + 1);
      expect(heard.slice(-last.length)).toEqual(last);
      expect(answer).toMatchObject(
        isBlamed
          ? HUNG_UP
          : {
              problem: 'server-unreachable',
              reason: 'the connection to the mail server was lost',
            },
      );
      expect(JSON.stringify(answer)).not.toMatch(/synthetic|marker/);
    });

    it('does not take the login for now', async () => {
      const server = await serverWith({ loginAnswer: '454 4.7.0 marker: temporary' });
      expect(await ask(server, [FROM])).toMatchObject({ problem: 'sending-limit', code: 454 });
    });

    it.each(['starttls', 'ssl'] as const)(
      'has a certificate that nobody vouches for, and gets no password with %s',
      async (security) => {
        const server = await serverWith({ security });
        writeFileSync(certificates, OTHER_CERTIFICATE);
        const question = { from: FROM, to: [FROM] };
        expect(
          await mailCheck().ask(mailboxAt(server.port, security), question, NEVER_STOPS),
        ).toMatchObject({ problem: 'bad-certificate' });
        expect(talkOf(server).filter((line) => line.startsWith('AUTH'))).toEqual([]);
      },
    );

    // Whoever is between the app and the mail server can have a good certificate for a name of their own.
    it.each(['starttls', 'ssl'] as const)(
      'has a trusted certificate for another name, and gets no password with %s',
      async (security) => {
        const server = await serverWith({ security });
        const port = await reachableAtAnotherName(server.port, onTestFinished);
        const question = { from: FROM, to: [FROM] };
        const answer = await mailCheck().ask(
          mailboxAt(port, security, ANOTHER_NAME),
          question,
          NEVER_STOPS,
        );
        expect(answer).toMatchObject({ outcome: 'stopped', problem: 'bad-certificate' });
        expect(talkOf(server)).toContain('(connected)');
        expect(talkOf(server).filter((line) => line.startsWith('AUTH'))).toEqual([]);
        expect(server.talk.join('\n')).not.toContain(PASSWORD);
      },
    );

    it('is down', async () => {
      const server = await serverWith();
      await server.stop();
      const answer = await ask(server.port, [FROM]);
      expect(answer).toMatchObject({ problem: 'server-unreachable', code: 111 });
    });

    it('is one that the app may not use, so nothing starts', async () => {
      const server = await serverWith();
      const message = 'made-up sentence';
      const refuse = { usable: false, use: 'sending', message } as const;
      const asked: unknown[] = [];
      const mailServers: MailCheckParts['mailServers'] = {
        check: (servers) => {
          asked.push(...servers);
          return Promise.resolve(refuse);
        },
      };
      expect(await ask(server, TO, { mailServers })).toEqual({
        outcome: 'stopped',
        problem: 'server-not-usable',
        reason: message,
        refused: [],
        leftOut: 0,
      });
      expect(asked).toEqual([{ host: 'localhost', port: server.port, use: 'sending' }]);
      expect(server.talk).toEqual([]);
      expect(readdirSync(temporary)).toEqual([]);
    });

    it('has an IPv6 address, which has no brackets once it gets to Python', async () => {
      const server = await serverWith();
      const upstream = {
        python: machine?.python ?? '',
        packageFolder: join(root, 'package'),
        ownPorts: [],
        acceptWeaker: false,
        // The strict form takes it for a refusal that this machine has no IPv6.
      };
      const answer = await mailCheck({ upstream }).ask(
        mailboxAt(server.port, 'starttls', '::1'),
        { from: FROM, to: [FROM] },
        NEVER_STOPS,
      );
      expect(answer).toMatchObject({ problem: 'server-unreachable' });
      // Nothing listens there, or this machine has no IPv6. With brackets, the name would not be found.
      expect(answer).toHaveProperty('code', expect.toBeOneOf([111, 97, 99, 101]));
    });

    it('offers no encryption, and gets no password', async () => {
      const heard: string[] = [];
      const port = await rawServer((socket) => {
        socket.write('220 marker\r\n');
        socket.on('data', (data) => {
          heard.push(data.toString());
          socket.write('250-marker\r\n250 AUTH PLAIN LOGIN\r\n');
        });
      });
      expect(await ask(port)).toMatchObject({ problem: 'server-unreachable' });
      expect(heard.join('')).not.toContain('AUTH');
    });

    it('takes back that it offers encryption, and gets no password', async () => {
      const heard: string[] = [];
      const port = await rawServer((socket) => {
        socket.write('220 marker\r\n');
        socket.on('data', (data) => {
          heard.push(data.toString());
          const isStart = data.toString().startsWith('STARTTLS');
          socket.write(
            isStart ? '554 marker\r\n' : '250-marker\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n',
          );
        });
      });
      expect(await ask(port)).toMatchObject({ problem: 'server-unreachable', code: 554 });
      expect(heard.join('')).not.toContain('AUTH');
    });

    it('hangs up', async () => {
      const port = await rawServer((socket) => socket.end());
      expect(await ask(port)).toMatchObject({ problem: 'server-unreachable' });
    });

    it.each(['smtp-mail.outlook.com', 'SMTP-Mail.Outlook.com', ' smtp-mail.outlook.com\u00a0'])(
      'is the one of Outlook, which takes no password, and is not even asked: "%s"',
      async (host) => {
        const upstream = {
          // If it asked after all, it could start nothing, so no test ever talks to that server.
          python: '/nowhere/python3',
          packageFolder: join(root, 'package'),
          ownPorts: [],
          acceptWeaker: false,
        };
        const question = { from: FROM, to: TO };
        const answer = await mailCheck({ upstream }).ask(
          mailboxAt(587, 'starttls', host),
          question,
          NEVER_STOPS,
        );
        expect(answer).toMatchObject({ outcome: 'stopped', problem: 'server-unreachable' });
        expect(answer).not.toHaveProperty('code');
      },
    );
  },
);

describe.skipIf(!machine?.landlock)(
  '[job-cycle] a check that takes too long',
  { timeout: 60_000 },
  () => {
    const limits = { talkMs: 1_000, killMs: 30_000 };
    const TOO_SLOW = {
      outcome: 'stopped',
      problem: 'server-unreachable',
      reason: 'the mail server takes too long to answer',
    };

    it('ends by itself at a server that says nothing', async () => {
      const began = performance.now();
      expect(await ask(await rawServer(() => undefined), TO, { limits })).toMatchObject(TOO_SLOW);
      expect(performance.now() - began).toBeLessThan(limits.killMs);
      expect(running()).toEqual([]);
    });

    it('ends at a server that says one letter at a time', async () => {
      const port = await rawServer((socket) => {
        const timer = setInterval(() => socket.write('2'), 50);
        socket.on('close', () => {
          clearInterval(timer);
        });
      });
      expect(await ask(port, TO, { limits })).toMatchObject(TOO_SLOW);
      expect(running()).toEqual([]);
    });

    it.each([
      ['line after line', '220-marker\r\n'],
      ['one line without an end', 'marker'],
    ])('ends at a server that never stops talking, with %s', async (_, words) => {
      const port = await rawServer((socket) => {
        const speak = (): void => {
          while (!socket.destroyed && socket.write(words.repeat(1_000)));
        };
        socket.on('drain', speak);
        speak();
      });
      const answer = await ask(port);
      expect(answer).toMatchObject({ outcome: 'stopped', problem: 'sender-not-checked' });
      expect(JSON.stringify(answer)).not.toContain('marker');
      expect(running()).toEqual([]);
    });

    it('does not wait long for a goodbye, and keeps the answer', async () => {
      // Answers everything up to the first address, and then nothing.
      const server = await serverWith();
      const port = await rawServer((client) => {
        const behind = connect(server.port, server.host);
        client.pipe(behind);
        client.on('close', () => behind.destroy());
        behind.on('error', () => undefined);
        behind.on('data', (data) => {
          if (talkOf(server).at(-1) !== 'RSET') client.write(data);
        });
      });
      const began = performance.now();
      expect(await ask(port)).toEqual({ outcome: 'taken', refused: [], leftOut: 0 });
      expect(performance.now() - began).toBeLessThan(20_000);
    });

    it('is killed when it does not end by itself', async () => {
      const silent = await rawServer(() => undefined);
      const answer = await ask(silent, TO, { limits: { talkMs: 50_000, killMs: 1_000 } });
      expect(answer).toMatchObject(TOO_SLOW);
      expect(running()).toEqual([]);
    });

    it('has 120 seconds to talk, and is killed after 140', async () => {
      // In place of Python: it notes what it is asked, and does not end by itself.
      const python = join(root, 'python');
      const heard = join(root, 'heard');
      writeFileSync(python, `#!/bin/sh\ncat > '${heard}'\nexec sleep 60\n`, { mode: 0o700 });
      const upstream = {
        python,
        packageFolder: join(root, 'package'),
        ownPorts: [],
        acceptWeaker: false,
      };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const asked = ask(587, TO, { upstream });
      // It is asked right after the clock for it has begun.
      while (!readFileSync(heard, { encoding: 'utf8', flag: 'a+' }).endsWith('}')) await breathe();
      expect(JSON.parse(readFileSync(heard, 'utf8'))).toMatchObject({ seconds: 120 });
      vi.advanceTimersByTime(139_999);
      // The clock that kills it still runs.
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(1);
      expect(await asked).toMatchObject(TOO_SLOW);
    });

    it('is killed when it is told to stop, and does not start when it was told before', async () => {
      const controller = new AbortController();
      let connections = 0;
      const port = await rawServer(() => {
        connections += 1;
        controller.abort();
      });
      const question = { from: FROM, to: TO };
      for (const count of [1, 1]) {
        await expect(
          mailCheck().ask(mailboxAt(port), question, controller.signal),
        ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
        expect(connections).toBe(count);
        expect(running()).toEqual([]);
        expect(readdirSync(temporary)).toEqual([]);
      }
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[isolation-rule-6] what others can see of a check',
  { timeout: 60_000 },
  () => {
    it('is no password and no address on its command line, and no file afterwards', async () => {
      const silent = await rawServer(() => undefined);
      const controller = new AbortController();
      const asked = mailCheck()
        .ask(mailboxAt(silent), { from: FROM, to: TO }, controller.signal)
        .catch(() => undefined);
      await vi.waitFor(
        () => {
          expect(running()).toHaveLength(1);
        },
        { timeout: 10_000 },
      );
      expect(readdirSync(temporary)).toHaveLength(1);
      const [line = ''] = running();
      // Of the ports, it gets the one for sending and the one for looking up names. Websites are not for it.
      expect(line).toContain(`"ports":[${String(silent)},53]`);
      for (const secret of [PASSWORD, FROM, 'example.org', 'broker']) {
        expect(line).not.toContain(secret);
      }
      controller.abort();
      await asked;
      expect(readdirSync(temporary)).toEqual([]);
    });

    it('is nothing in the words of the mail server, and no address, in what comes out of the process', async () => {
      const upstream = {
        python: machine?.python ?? '',
        packageFolder: join(root, 'package'),
        ownPorts: [],
        acceptWeaker: false,
      };
      const words = '550 5.7.1 marker <zoe@example.org> limit';
      for (const options of [
        { loginAnswer: words },
        { senderAnswer: words },
        { recipientAnswer: () => words },
      ] as const) {
        const { port } = await serverWith(options);
        const environment = buildJobEnvironment({
          home: temporary,
          inherited: {},
          mail: await mailVariables(mailboxAt(port), certificates),
          mailAddresses: { sending: ['127.0.0.1'] },
        });
        const script = fileURLToPath(new URL('./check_sender.py', import.meta.url));
        const run = { kind: 'script', name: script, arguments: [] } as const;
        const { code, output, problem } = await runToEnd(
          upstreamCommand(upstream, run, environment),
          {
            folder: temporary,
            environment,
            input: JSON.stringify({ sender: FROM, addresses: TO, seconds: 20 }),
            timeoutMs: 30_000,
          },
        );
        expect({ code, problem }).toEqual({ code: 0, problem: '' });
        expect(output).toContain('"code": 550');
        expect(output).not.toMatch(/marker|example/);
        expect(output).not.toContain(PASSWORD);
      }
    });

    it('is no password in an error, also when nothing could start', async () => {
      const server = await serverWith();
      const upstream = {
        python: '/nowhere/python3',
        packageFolder: join(root, 'package'),
        ownPorts: [],
        acceptWeaker: false,
      };
      const error: unknown = await ask(server, TO, { upstream }).catch((reason: unknown) => reason);
      expect(error).toMatchObject({ problem: 'not-finished', problemCode: 'JOB-02' });
      expect(JSON.stringify([error, String(error)])).not.toContain(PASSWORD);
      expect(readdirSync(temporary)).toEqual([]);
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[isolation-rule-5] the sandbox of a check',
  { timeout: 60_000 },
  () => {
    it('lets it use no port of the app or its database', async () => {
      const server = await serverWith();
      const upstream = {
        python: machine?.python ?? '',
        packageFolder: join(root, 'package'),
        ownPorts: [server.port],
        acceptWeaker: false,
      };
      await expect(ask(server, TO, { upstream })).rejects.toMatchObject({
        problem: 'refused',
        problemCode: 'MAILBOX-01',
      });
      expect(talkOf(server)).toEqual([]);
      expect(readdirSync(temporary)).toEqual([]);
    });

    it('gives it the settings for sending, and none for reading', async () => {
      // Without them it could not reach the port of the server for reading.
      const server = await serverWith();
      const upstream = {
        python: machine?.python ?? '',
        packageFolder: join(root, 'package'),
        // The port for reading. A job with settings for reading would be refused.
        ownPorts: [993],
        acceptWeaker: false,
      };
      expect(await ask(server, TO, { upstream })).toMatchObject({ outcome: 'taken' });
    });

    it('is the reason when it cannot start, and not the mail server', async () => {
      const server = await serverWith();
      // The launcher refuses a folder that the job could read and change at once.
      const upstream = {
        python: machine?.python ?? '',
        packageFolder: root,
        ownPorts: [],
        acceptWeaker: false,
      };
      await expect(ask(server, TO, { upstream })).rejects.toMatchObject({
        problem: 'no-sandbox',
        problemCode: 'JOB-02',
      });
      expect(talkOf(server)).toEqual([]);
      expect(readdirSync(temporary)).toEqual([]);
    });

    it('says when there is no room for its folder', async () => {
      const server = await serverWith();
      const nowhere = join(root, 'marker-nowhere');
      const error: unknown = await ask(server, TO, { temporaryFolder: nowhere }).catch(
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ problem: 'disk', problemCode: 'DISK-01' });
      expect(String(error)).not.toContain('marker');
      expect(talkOf(server)).toEqual([]);
    });
  },
);

describe('[mail-connection] settings that cannot be used', () => {
  it('are refused before anything starts, without repeating them', async () => {
    const wrong = { ...mailboxAt(587), password: new Secret('marker\npassword') };
    const error: unknown = await mailCheck()
      .ask(wrong, { from: FROM, to: TO }, NEVER_STOPS)
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ problem: 'refused' });
    expect(String(error)).not.toContain('marker');
  });

  it.each(['packageFolder', 'temporaryFolder', 'certificates'] as const)(
    'are refused at the start of the app when the path in %s is not absolute',
    (name) => {
      const upstream = {
        python: '/usr/bin/python3',
        packageFolder: name === 'packageFolder' ? 'marker' : '/',
        ownPorts: [],
        acceptWeaker: false,
      };
      const more = name === 'packageFolder' ? { upstream } : { [name]: 'marker' };
      expect(() => mailCheck(more)).toThrow('must be an absolute path');
    },
  );
});
