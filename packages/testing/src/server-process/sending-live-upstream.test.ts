import { fork, type ChildProcess } from 'node:child_process';
import { cpSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import { readCountingRecord } from '../../../upstream-adapter/src/gateway/record-copy.js';
import {
  installUpstream,
  Person,
  type Installation,
} from '../../../upstream-adapter/src/person.test-helper.js';
import type { SmtpTestServerOptions } from '../mail/smtp-test-server.js';
import { textOf } from './mail-text.test-helper.js';
import { cleanUp, emptyFolder } from './server-process.test-helper.js';
import { across, type Across } from './sending-across-processes.test-helper.js';
import type { SendingProcess } from './sending-in-own-process.test-helper.js';

/**
 * The real pinned removal tool sends what somebody approved, in the processes of the app, to a mail server
 * on this machine. Then what that server got is compared with what the database says, letter by letter.
 * All data is synthetic, and nothing here has a network.
 */
const upstreamFolder = liveUpstreamDirectory('Sending what was approved', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const ENTRY = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));

const COMPANIES = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((name) => ({
  name: `${name} Synthetic`,
  email: `privacy@${name.toLowerCase()}.example.org`,
}));

let upstream: Installation;

interface World {
  /** Zoë with the removal tool, for what the app does not do. Her folder is copied for the app. */
  readonly zoe: Person;
  readonly sender: Across;
  /** Ends the process that does the jobs now. */
  readonly stop: (how: 'SIGKILL' | 'SIGTERM') => void;
  /** From now on another mail server is there. */
  readonly nowMailServer: (options?: SmtpTestServerOptions) => Promise<void>;
  readonly delivered: () => readonly { readonly to: string; readonly text: string }[];
  /** What happens when the mail server has so many letters, before it can say so. */
  readonly atLetter: (number: number, what: () => 'answers' | 'hangs up') => void;
}

/** Two first letters that go, one that the person can leave out, and an answer to a fourth company. */
async function world(
  { onTestFinished }: TestContext,
  settings: Readonly<Record<string, string>> = {},
): Promise<World> {
  const zoe = await Person.create(upstream, onTestFinished, { brokers: COMPANIES });
  const [answered] = await zoe.writeLetters();
  if (answered === undefined) throw new Error('No letters');
  await zoe.receiveIdDemand(answered);

  let when = Infinity;
  let before: Parameters<World['atLetter']>[1] = () => 'answers';
  const relay = createServer((client) => {
    const server = connect(zoe.smtp.port, zoe.smtp.host);
    client.pipe(server);
    server.on('data', (data) => {
      if (zoe.delivered.length < when || before() === 'answers') client.write(data);
      else client.destroy();
    });
    for (const [one, other] of [
      [client, server],
      [server, client],
    ] as const) {
      one.on('error', () => other.destroy());
      one.on('close', () => other.destroy());
    }
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  cleanUp.push(() => relay.close());
  const { settings: mail } = zoe.mailbox;
  const { port } = relay.address() as AddressInfo;

  const folder = emptyFolder();
  let child: ChildProcess | undefined;
  const start = (given: SendingProcess): ChildProcess => {
    child = fork(ENTRY, [JSON.stringify(given)], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { PATH: process.env['PATH'] },
    });
    const { pid } = child;
    cleanUp.push(() => pid !== undefined && child?.kill('SIGKILL'));
    return child;
  };
  // With what came to those that are not there any more.
  const servers = [zoe.smtp];
  const delivered: World['delivered'] = () =>
    servers
      .flatMap(({ messages }) => messages)
      .map(({ envelopeTo, raw }) => ({ to: envelopeTo[0] ?? '', text: textOf(raw) }));
  const sender = await across({
    folder,
    databaseUrl: `sqlite:${join(folder, 'unlisted.db')}`,
    mail: { ...mail, sending: { ...mail.sending, port } },
    settings: {
      ...{ UPSTREAM_FOLDER: upstreamFolder ?? '', MAIL_CERTIFICATES: zoe.certificates },
      ...settings,
    },
    write: (home) => {
      cpSync(zoe.home, home, { recursive: true });
    },
    readRecord: async (home) => {
      const { record } = await readCountingRecord(home);
      if (record === undefined) throw new Error('There is no record');
      return record;
    },
    delivered,
    start,
  });
  onTestFinished(() => sender.close());
  return {
    zoe,
    sender,
    delivered,
    stop: (how) => {
      child?.kill(how);
    },
    nowMailServer: async (options) => {
      await zoe.replaceSmtp(options);
      servers.push(zoe.smtp);
    },
    atLetter: (number, what) => {
      when = number;
      before = () => {
        when = Infinity;
        return what();
      };
    },
  };
}

describe.skipIf(upstreamFolder === undefined)(
  '[review-approve] the real removal tool sends what somebody approved',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    beforeAll(() => {
      upstream = installUpstream(upstreamFolder ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    /** Whatever happened is over. The person says what is true, and the rest goes. */
    async function goOn(
      { sender }: World,
      expected: { readonly gone: number; readonly inDoubt: number },
    ): Promise<void> {
      await sender.recover();
      expect(await sender.compare(), sender.output()).toEqual(expected);
      await sender.finish();
    }

    it('once each, word for word, and nothing that was left out', async (test) => {
      const all = await world(test);
      const { delivered, sender } = all;
      const shown = await sender.waiting();
      expect(shown).toHaveLength(4);
      await sender.approve(1);
      expect(await sender.runUntil()).toBe('done');
      const states = (await sender.last()).letters.map(({ state }) => state);
      expect(states).toEqual(['went', 'went', 'went', 'set-aside']);
      expect(await sender.waiting()).toEqual([]);
      expect(delivered().map(({ to }) => to)).not.toContain(shown.at(-1)?.to);
      expect(sender.output()).toContain('Sent the approved letters');
      expect(sender.output()).not.toMatch(/example\.org|Synthetic|Zoë|synthetic-app-password/);
      await goOn(all, { gone: 3, inDoubt: 0 });
    });

    it('and nothing when a letter waits by now that nobody was shown', async (test) => {
      const { delivered, sender, zoe } = await world(test);
      await sender.approve(1);
      await zoe.addBroker({ name: 'Echo Synthetic', email: 'privacy@echo.example.org' });
      await zoe.writeLetters();
      cpSync(zoe.home, sender.home, { recursive: true });
      expect(await sender.runUntil()).toBe('done');
      // An admin looks at what changed outside the app. The approval is of no use after that either.
      await sender.recover();
      expect(await sender.runUntil()).toBe('done');
      expect(delivered()).toEqual([]);
      expect(await sender.compare()).toEqual({ gone: 0, inDoubt: 0 });
      expect(await sender.waiting()).toHaveLength(5);
    });

    it('[abuse-limits] and no more first letters than LETTERS_A_DAY, over two sends', async (test) => {
      const { delivered, sender } = await world(test, { LETTERS_A_DAY: '1' });
      const [answer, ...first] = await sender.waiting();
      expect([answer?.followUp, first.map(({ followUp }) => followUp)]).toEqual([
        expect.any(String),
        [undefined, undefined, undefined],
      ]);
      await sender.approve();
      expect(await sender.runUntil()).toBe('done');
      expect(delivered().map(({ to }) => to)).toEqual([answer?.to, first[0]?.to]);
      expect(await sender.compare()).toEqual({ gone: 2, inDoubt: 0 });
      await sender.approve();
      expect(await sender.runUntil()).toBe('done');
      expect(delivered()).toHaveLength(2);
      expect((await sender.last()).ended).toMatchObject({ stopped: 'daily-limit' });
      expect(await sender.waiting()).toHaveLength(2);
    });

    it.for([1, 2])(
      '[failure-contract] and is killed while the mail server has letter %i',
      async (number, test) => {
        const all = await world(test);
        const { atLetter, sender, stop } = all;
        await sender.approve(1);
        atLetter(number, () => {
          stop('SIGKILL');
          return 'hangs up';
        });
        expect(await sender.runUntil()).toBe('stopped');
        // The one at the mail server, and those whose turn had not come. Upstream has noted the others.
        await goOn(all, { gone: number, inDoubt: 4 - number });
      },
    );

    it.for([
      // The answer is noted or not, and one first letter of two can go.
      [1, 3, 2],
      [2, 2, 1],
    ] as const)(
      '[failure-contract] and no more can have gone than the page says, when it is killed at letter %i of a day with room for two',
      async ([number, inDoubt, atMost], test) => {
        const all = await world(test, { LETTERS_A_DAY: '2' });
        const { atLetter, sender, stop } = all;
        await sender.approve(1);
        atLetter(number, () => {
          stop('SIGKILL');
          return 'hangs up';
        });
        expect(await sender.runUntil()).toBe('stopped');
        await sender.recover();
        expect(await sender.compare()).toEqual({ gone: number, inDoubt });
        expect(await sender.atMost()).toBe(atMost);
        await sender.finish();
      },
    );

    it.for([
      ['when a letter was left out', 'after gateway.setAside', 0, 0],
      ['when letters may be on their way', 'after sendings.begin', 0, 3],
      ['before what came of them is saved', 'before sendings.end', 3, 0],
    ] as const)('[failure-contract] and is killed %s', async ([, at, gone, inDoubt], test) => {
      const all = await world(test);
      await all.sender.approve(1);
      expect(await all.sender.runUntil({ how: 'SIGKILL', at })).toBe('ended');
      await goOn(all, { gone, inDoubt });
    });

    it('[failure-contract] and is told to stop between two letters', async (test) => {
      const all = await world(test);
      const { atLetter, sender, stop } = all;
      await sender.approve(1);
      atLetter(2, () => {
        stop('SIGTERM');
        return 'answers';
      });
      expect(await sender.runUntil()).toBe('stopped');
      const { gone, inDoubt } = await sender.compare();
      expect(gone).toBe(2);
      await goOn(all, { gone, inDoubt });
    });

    it('[failure-contract] and loses the mail server after a letter, and does not try again by itself', async (test) => {
      const all = await world(test);
      const { atLetter, sender } = all;
      await sender.approve(1);
      atLetter(2, () => 'hangs up');
      expect(await sender.runUntil()).toBe('done');
      expect((await sender.last()).ended?.stopped).toBeDefined();
      expect(await sender.approve()).toBe('open-question');
      // Another process looks for work, and finds none.
      expect(await sender.runUntil()).toBe('done');
      await goOn(all, { gone: 2, inDoubt: 1 });
    });

    it('[failure-contract] and stops when the mailbox takes no more, with what came of each', async (test) => {
      const all = await world(test);
      const { delivered, nowMailServer, sender } = all;
      const [, , third] = await sender.waiting();
      await nowMailServer({ limitSubjectsContaining: third?.ref ?? '' });
      await sender.approve(1);
      expect(await sender.runUntil()).toBe('done');
      expect(delivered()).toHaveLength(2);
      expect((await sender.last()).ended?.stopped).toBe('sending-limit');
      await nowMailServer();
      await goOn(all, { gone: 2, inDoubt: 0 });
    });

    it('[failure-contract] and sends nothing when the mail server refuses the password', async (test) => {
      const all = await world(test);
      const { delivered, nowMailServer, sender } = all;
      await nowMailServer({ loginAnswer: '535 5.7.8 Username and Password not accepted' });
      await sender.approve(1);
      expect(await sender.runUntil()).toBe('done');
      expect(delivered()).toEqual([]);
      expect((await sender.last()).ended?.stopped).toBe('wrong-password');
      await nowMailServer();
      // The server would take it now. Nobody tries it again before the person has typed one in.
      expect(await sender.approve(1)).toBe('mailbox-not-ready');
      await sender.connect();
      await goOn(all, { gone: 0, inDoubt: 0 });
    });
  },
);
