import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import {
  asPersonId,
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
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterAll, beforeAll, type TestContext } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { REAL_TIMERS } from './real-timers.test-helper.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// Sending and reading mail on the real pinned release, with mail servers on this machine only: what
// goes wrong there, and what the app then says (docs/research/upstream-findings.md, sections 5 and 7).
// The common cases are in the suites that the fake passes too.
// The tests are in three files, because GitHub can only run whole files at the same time:
// `mail-refused-`, `mail-` and `mail-reading-live-upstream.test.ts`.
export const upstreamDirectory = liveUpstreamDirectory('the test of sending and reading mail', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

export const broker = (name: string): Broker => ({
  name: `${name} Synthetic`,
  email: `privacy@${name.toLowerCase()}.example.org`,
});
export const [ALPHA, BRAVO, CHARLIE] = [broker('Alpha'), broker('Bravo'), broker('Charlie')];

export const person = asPersonId('11111111-1111-4111-8111-111111111111');

/** Upstream waits two seconds after each letter. */
export const FAST = `
import time
sleep = time.sleep
time.sleep = lambda seconds: sleep(min(seconds, 0.01))
`;

export const NOTHING_WENT = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
} as const;

export interface Zoe {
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

export interface LiveMail {
  readonly upstream: Installation;
  /** Waits as long as it does for everybody. */
  readonly atItsPace: Installation;
  readonly personWith: (
    test: TestContext,
    brokers: readonly Broker[],
    installation?: Installation,
  ) => Promise<Zoe>;
  readonly sendingBy: (zoe: Person, port: number) => MailboxLogin;
  readonly monthPasses: (zoe: Person) => void;
  readonly letterWaitsAgain: (zoe: Person, ref: string) => void;
  readonly hangingUpAt: (test: TestContext, zoe: Person, number: number) => Promise<MailboxLogin>;
  readonly relayed: (
    test: TestContext,
    zoe: Person,
    pass: (data: Buffer, client: Socket) => void,
  ) => Promise<number>;
}

/** For inside a `describe`: what is there for all tests of mail, in whichever file they are. */
export function useLiveMail(): LiveMail {
  let upstream: Installation;
  /** Waits as long as it does for everybody. */
  let atItsPace: Installation;

  beforeAll(() => {
    const directory = upstreamDirectory ?? '';
    upstream = installUpstream(directory, FAST);
    atItsPace = installUpstream(directory);
  });
  afterAll(() => {
    upstream.remove();
    atItsPace.remove();
  });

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
      commands: NO_COMMANDS,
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

  return {
    get upstream() {
      return upstream;
    },
    get atItsPace() {
      return atItsPace;
    },
    personWith,
    sendingBy,
    monthPasses,
    letterWaitsAgain,
    hangingUpAt,
    relayed,
  };
}
