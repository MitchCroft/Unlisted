import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asRequestRef,
  MailServerCheck,
  Secret,
  type MailboxLogin,
  type MailServerInUse,
  type StopSignal,
} from '@unlisted/core';
import {
  FakeAllowedMailServers,
  FakeImapServer,
  FakeNameLookup,
  FakeSmtpServer,
  FakeTimers,
  NEVER_STOPS,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ANOTHER_NAME, reachableAtAnotherName } from '../mail-check/another-name.test-helper.js';
import { SubprocessMailCheck } from '../mail-check/index.js';
import { LOOPBACK, mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { SubprocessReplyTextReader } from '../reply-text/index.js';
import { onAFreePort } from '../sandbox/free-port.test-helper.js';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import type { MailProgramParts } from './run-mail-program.js';

const machine = await sandboxOnThisMachine();

const ZOE = 'zoe@example.org';
const PASSWORD = 'synthetic-marker-password';
const REF = asRequestRef('req-1a2b3c4d');
const REPLY = {
  raw: `From: privacy@alpha.example.net\nSubject: ${REF}\nMessage-ID: <1@alpha.example.net>\n\nDone.`,
  receivedAt: new Date('2026-12-20T10:30:00Z'),
};

/** Everything of the app that starts a program of its own to talk to a mail server. */
interface Job {
  readonly use: MailServerInUse['use'];
  readonly start: (
    parts: MailProgramParts & { readonly logger: RecordingLogger },
    mailbox: MailboxLogin,
    stop?: StopSignal,
  ) => Promise<unknown>;
  /** What comes back when the server may not be used. */
  readonly refused: (stopped: { problem: string; reason: string }) => unknown;
}

const question = {
  mailIds: ['<1@alpha.example.net>'],
  letters: [{ ref: REF, sentAt: new Date('2026-12-01T10:00:00Z'), mailIds: [] }],
};
const JOBS: readonly (readonly [string, Job])[] = [
  [
    'the check before a send',
    {
      use: 'sending',
      start: (parts, mailbox, stop = NEVER_STOPS) =>
        new SubprocessMailCheck(parts).ask(mailbox, { from: ZOE, to: [ZOE] }, stop),
      refused: (stopped) => ({ outcome: 'stopped', ...stopped, refused: [], leftOut: 0 }),
    },
  ],
  [
    'the reading of replies',
    {
      use: 'reading',
      start: (parts, mailbox, stop = NEVER_STOPS) =>
        new SubprocessReplyTextReader(parts).read(mailbox, question, stop),
      refused: (stopped) => ({
        foldersNotFound: [],
        stopped,
        mails: [
          {
            mailId: '<1@alpha.example.net>',
            withThisId: 0,
            outcome: 'not-read',
            because: 'not-reached',
          },
        ],
      }),
    },
  ],
  [
    'the test of a mailbox',
    {
      use: 'reading',
      start: (parts, mailbox, stop = NEVER_STOPS) =>
        new SubprocessReplyTextReader(parts).signIn(mailbox, stop),
      refused: (stopped) => ({ foldersNotFound: [], stopped }),
    },
  ],
];

/** Both servers of the mailbox are at this name and these ports. */
const mailboxAt = (ports: { sending: number; reading: number }): MailboxLogin => ({
  settings: {
    username: ZOE,
    sending: { host: 'localhost', port: ports.sending, security: 'ssl' },
    reading: { host: 'localhost', port: ports.reading, security: 'ssl' },
  },
  password: new Secret(PASSWORD),
});

/** The parts of a job that can start nothing: there is no such Python, and no folder to make one in. */
function partsThatStartNothing(): Omit<MailProgramParts, 'mailServers'> {
  const root = makeRoot();
  return {
    upstream: {
      python: '/nowhere/python3',
      packageFolder: root,
      ownPorts: [],
      acceptWeaker: false,
    },
    inherited: {},
    certificates: join(root, 'certificates.pem'),
    temporaryFolder: join(root, 'nowhere'),
  };
}

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-mail-program-')));
  onTestFinished(() => {
    rmSync(root, { recursive: true });
  });
  writeFileSync(join(root, 'certificates.pem'), '');
  return root;
}

/** Counts who connects to this port of the address that the name really has. */
async function decoyAt(port: number): Promise<() => number> {
  let visits = 0;
  const server = createServer((socket) => {
    visits += 1;
    socket.destroy();
  });
  onTestFinished(() => {
    server.close();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK, resolve);
  });
  return () => visits;
}

describe.each(JOBS)('[outbound-urls] a mail server that may not be used: %s', (_, job) => {
  it('is refused before anything is made or started, with one entry in the log', async () => {
    const logger = new RecordingLogger();
    const mailServers = new MailServerCheck({
      names: new FakeNameLookup().set('localhost', [LOOPBACK]),
      allowed: new FakeAllowedMailServers(),
      timers: new FakeTimers(),
      logger,
    });
    const parts = { ...partsThatStartNothing(), mailServers, logger };
    const answer = await job.start(parts, mailboxAt({ sending: 587, reading: 993 }));
    expect(answer).toEqual(
      job.refused({
        problem: 'server-not-usable',
        reason: expect.stringContaining('Unlisted cannot use this server.') as string,
      }),
    );
    expect(logger.entries).toMatchObject([
      { level: 'warn', fields: { use: job.use, problemCode: 'MAILBOX-10' } },
    ]);
    expect(logger.contains('localhost')).toBe(false);
  });

  it('is only the one that the job talks to, and is not asked about after a stop', async () => {
    const asked: MailServerInUse[] = [];
    const parts = {
      ...partsThatStartNothing(),
      logger: new RecordingLogger(),
      mailServers: {
        check: (servers: readonly MailServerInUse[]) => {
          asked.push(...servers);
          return Promise.resolve({ usable: false, use: job.use, message: 'made-up' } as const);
        },
      },
    };
    const ports = { sending: 587, reading: 993 };
    await job.start(parts, mailboxAt(ports));
    const only = [{ host: 'localhost', port: ports[job.use], use: job.use }];
    expect(asked).toEqual(only);
    await expect(job.start(parts, mailboxAt(ports), AbortSignal.abort())).rejects.toMatchObject({
      name: 'UpstreamError',
      problem: 'not-finished',
    });
    expect(asked).toEqual(only);
  });
});

describe.skipIf(!machine?.landlock).each(JOBS)(
  '[outbound-urls] a name that leads elsewhere by the time of the connection: %s',
  { timeout: 60_000 },
  (_, job) => {
    it('gets the job to the address that was checked, and nobody else has a visit', async () => {
      const login = { username: ZOE, password: PASSWORD };
      const servers = {
        sending: await FakeSmtpServer.start({ login, security: 'ssl' }),
        reading: await FakeImapServer.start({ login, inbox: [REPLY] }),
      };
      onTestFinished(async () => {
        await servers.sending.stop();
        await servers.reading.stop();
      });
      const server = servers[job.use];
      const root = makeRoot();
      writeFileSync(join(root, 'certificates.pem'), server.certificatePem);
      const [temporaryFolder, packageFolder] = [join(root, 'temporary'), join(root, 'package')];
      mkdirSync(temporaryFolder);
      mkdirSync(packageFolder);
      // For this machine, the name is the address where the other one waits.
      const { port, visits } = await onAFreePort(async () => {
        const free = await reachableAtAnotherName(server.port, onTestFinished);
        return { port: free, visits: await decoyAt(free) };
      });
      const logger = new RecordingLogger();
      const answer = await job.start(
        {
          upstream: {
            python: machine?.python ?? '',
            packageFolder,
            ownPorts: [],
            acceptWeaker: false,
            strict: true,
          },
          inherited: {},
          certificates: join(root, 'certificates.pem'),
          mailServers: mailServersOnLoopback({ localhost: ANOTHER_NAME }),
          temporaryFolder,
          logger,
        },
        mailboxAt({ sending: port, reading: port }),
      );
      expect(answer).not.toHaveProperty('stopped');
      expect(answer).not.toMatchObject({ outcome: 'stopped' });
      expect(server.talk.filter((line) => /^(?:LOGIN|AUTH)\b/i.test(line))).toHaveLength(1);
      expect(visits()).toBe(0);
      expect(logger.entries).toEqual([]);
      expect(readdirSync(temporaryFolder)).toEqual([]);
    });
  },
);
