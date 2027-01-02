import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asPersonId, type MailboxLogin } from '@unlisted/core';
import {
  EVERY_BROKER,
  FakeMailCheck,
  FakeTimers,
  HELD,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UpstreamMcpClient, upstreamMcpCommand, type JobCommand } from '../mcp/index.js';
import { writeStandIn } from '../mcp/stand-in-upstream.test-helper.js';
import { anyCommand } from '../sandbox/any-command.test-helper.js';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import { onOtherKernel } from '../sandbox/sandbox-runs.test-helper.js';
import { fixtureText } from '../state/fixtures.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { EVERY_JOB, MAILBOX, MARKER_PASSWORD } from './every-method.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// The gateway with the real launcher, and a made-up package in the place of upstream. What a job can
// reach is in ../mcp/sandboxed-jobs.test.ts. This is about what the app says when a job does not start,
// and when one ends like a job that did not.
const machine = await sandboxOnThisMachine();
const python = machine?.python ?? '';
const landlock = machine?.landlock ?? 0;
const person = asPersonId('11111111-1111-4111-8111-111111111111');
const OWN_PORT = 5432;

let root: string;
let home: string;
let logger: RecordingLogger;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-gateway-')));
  home = join(root, 'person');
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, 'state.json'), fixtureText('v1228'));
  writeStandIn(join(root, 'package'), {
    first: "import os; open(os.path.join(os.environ['FDB_HOME'], 'ran'), 'w').close()",
  });
  logger = new RecordingLogger();
});
afterEach(() => {
  rmSync(root, { recursive: true });
});

const sandboxed: JobCommand = (environment) =>
  upstreamMcpCommand({
    python,
    packageFolder: join(root, 'package'),
    ownPorts: [OWN_PORT],
    acceptWeaker: false,
  })(environment);

function gatewayWith(command: JobCommand = sandboxed): SubprocessUpstreamGateway {
  return new SubprocessUpstreamGateway({
    folders: { open: () => Promise.resolve(home) },
    client: new UpstreamMcpClient({ command, logger, stopGraceMs: 1_000 }),
    commands: NO_COMMANDS,
    inherited: {},
    logger,
    mailCertificates: '/etc/ssl/certs/ca-certificates.crt',
    mailServers: mailServersOnLoopback(),
    mailCheck: new FakeMailCheck(),
    people: peopleWhoAgreed(person),
    timers: new FakeTimers(),
    runs: new RecordingRuns(),
  });
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(landlock === 0)(
  '[failure-contract] a job that cannot be limited',
  { timeout: 30_000 },
  () => {
    const withoutLandlock: JobCommand = (environment) =>
      onOtherKernel(
        python,
        { answers: [{ call: 'landlock_create_ruleset', answer: 38 }] },
        sandboxed(environment),
      );

    it.each(EVERY_JOB)('is a failure of its own in %s, with its reason', async (_method, call) => {
      const error = await failureOf(call(gatewayWith(withoutLandlock), person));
      const reason =
        'The job was not started, because it could not be limited: Landlock, which limits files, is not part of this kernel';
      expect(error).toMatchObject({
        name: 'UpstreamError',
        problem: 'no-sandbox',
        message: reason,
        problemCode: 'JOB-01',
      });
      expect(existsSync(join(home, 'ran'))).toBe(false);
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: 'Upstream job failed',
          fields: { failure: 'no-sandbox', reason, problemCode: 'JOB-01' },
        },
      ]);
      expect(logger.contains(root)).toBe(false);
      expect(logger.contains(MARKER_PASSWORD)).toBe(false);
    });

    it('keeps the code for a Python that is not there', async () => {
      const missing: JobCommand = (environment) =>
        anyCommand(join(root, 'no-python'), sandboxed(environment).args);
      const [, [, call]] = EVERY_JOB as [unknown, (typeof EVERY_JOB)[number]];
      expect(await failureOf(call(gatewayWith(missing), person))).toMatchObject({
        problem: 'not-finished',
        problemCode: 'JOB-02',
      });
    });
  },
);

describe.skipIf(landlock === 0)(
  '[isolation-rule-5] a mailbox at a port of the app or its database',
  { timeout: 30_000 },
  () => {
    const mailboxAt = (use: 'sending' | 'reading'): MailboxLogin => ({
      ...MAILBOX,
      settings: {
        ...MAILBOX.settings,
        [use]: { ...MAILBOX.settings[use], host: 'localhost', port: OWN_PORT },
      },
    });

    it.each(['sending', 'reading'] as const)(
      'starts no job when it is the one for %s',
      async (use) => {
        const gateway = gatewayWith();
        const { waiting: approved } = await gateway.readRecord(person);
        const options = { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
        for (const work of [
          () => gateway.sendQueued(person, mailboxAt(use), options, HELD),
          () => gateway.readReplies(person, mailboxAt(use), HELD),
        ]) {
          expect(await failureOf(work())).toMatchObject({
            name: 'UpstreamError',
            problem: 'refused',
            problemCode: 'MAILBOX-01',
          });
        }
        expect(existsSync(join(home, 'ran'))).toBe(false);
        expect(logger.entries.map(({ fields }) => fields['problemCode'])).toEqual([
          'MAILBOX-01',
          'MAILBOX-01',
        ]);
        expect(logger.contains('localhost')).toBe(false);
      },
    );
  },
);

describe.skipIf(landlock === 0)(
  '[failure-contract] a job that ends like one that did not start',
  { timeout: 30_000 },
  () => {
    // Any program can end with these codes and print these words, also after it sent a letter.
    it.each([100, 101])(
      'may have sent a letter, also when it ends with %i and the words of the launcher',
      async (code) => {
        const words = 'sandbox: this kernel cannot filter system calls';
        writeStandIn(join(root, 'package'), {
          tools: {
            fdb_status: '{}',
            fdb_send: `os.write(2, b'${words}\\n') and os._exit(${String(code)})`,
          },
        });
        const gateway = gatewayWith();
        const { waiting: approved } = await gateway.readRecord(person);
        const result = await gateway.sendQueued(
          person,
          MAILBOX,
          { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
          HELD,
        );
        expect(result).toMatchObject({ sent: [], stopped: 'interrupted', mayHaveGone: 'one' });
        expect(logger.contains('no-sandbox')).toBe(false);
        expect(logger.contains('cannot filter')).toBe(false);
      },
    );
  },
);
