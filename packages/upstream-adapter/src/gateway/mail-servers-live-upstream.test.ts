import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import {
  asPersonId,
  MailServerCheck,
  type MailboxLogin,
  type UpstreamGateway,
} from '@unlisted/core';
import {
  FakeAllowedMailServers,
  EVERY_BROKER,
  FakeNameLookup,
  FakeTimers,
  HELD,
  RecordingLogger,
  peopleWhoAgreed,
  RecordingRuns,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { ANOTHER_NAME, reachableAtAnotherName } from '../mail-check/another-name.test-helper.js';
import { LOOPBACK, mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import { installUpstream, Person, type Installation } from '../person.test-helper.js';
import { onAFreePort } from '../sandbox/free-port.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import type { GatewayParts } from './job.js';
import { REAL_TIMERS } from './real-timers.test-helper.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

const upstreamDirectory = liveUpstreamDirectory('The mail servers that upstream connects to', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const ALPHA = { name: 'Alpha Data', email: 'privacy@alpha.example.org' };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[outbound-urls] where the pinned release connects to (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: 120_000 },
    () => {
      let upstream: Installation;
      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      /** Everybody who connects to the address that the name really has, at the port of another one. */
      async function decoyAt(port: number, { onTestFinished }: TestContext): Promise<() => number> {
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

      const gatewayFor = (
        zoe: Person,
        mailServers: GatewayParts['mailServers'],
        logger = new RecordingLogger(),
      ): UpstreamGateway =>
        new SubprocessUpstreamGateway({
          folders: { open: () => Promise.resolve(zoe.home) },
          client: new UpstreamMcpClient({ command: upstream.mcp, logger }),
          commands: NO_COMMANDS,
          inherited: { PATH: '/usr/bin:/bin' },
          runs: new RecordingRuns(),
          logger,
          mailCertificates: zoe.certificates,
          mailServers,
          mailCheck: upstream.mailCheck(zoe.certificates, mailServers),
          people: peopleWhoAgreed(person),
          timers: REAL_TIMERS,
        });

      async function sendAll(gateway: UpstreamGateway, mailbox: MailboxLogin): Promise<unknown> {
        const { waiting: approved } = await gateway.readRecord(person);
        const options = { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
        return gateway.sendQueued(person, mailbox, options, HELD);
      }

      it('is the address that the app has checked, and not the one that the name has by then', async (test) => {
        const zoe = await Person.create(upstream, test.onTestFinished, { brokers: [ALPHA] });
        const [letter] = await zoe.writeLetters();
        const elsewhere = (server: number): Promise<{ port: number; visits: () => number }> =>
          onAFreePort(async () => {
            const port = await reachableAtAnotherName(server, test.onTestFinished);
            return { port, visits: await decoyAt(port, test) };
          });
        const [sending, reading] = [await elsewhere(zoe.smtp.port), await elsewhere(zoe.imap.port)];
        const { settings, password } = zoe.mailbox;
        const mailbox = {
          password,
          settings: {
            ...settings,
            sending: { ...settings.sending, port: sending.port },
            reading: { ...settings.reading, port: reading.port },
          },
        };
        const gateway = gatewayFor(zoe, mailServersOnLoopback({ localhost: ANOTHER_NAME }));

        const result = await sendAll(gateway, mailbox);
        expect(result).toMatchObject({ sent: [{ ref: letter?.ref }], mayHaveGone: 'none' });
        expect(result).not.toHaveProperty('stopped');
        expect(zoe.delivered).toEqual([ALPHA.email]);

        zoe.receive({ from: ALPHA.email, subject: `Re: ${letter?.ref ?? ''}`, body: 'Received.' });
        const read = await gateway.readReplies(person, mailbox, HELD);
        expect(read).not.toHaveProperty('stopped');
        expect(read.replies).toHaveLength(1);
        expect([sending.visits(), reading.visits()]).toEqual([0, 0]);
      });

      it('has to have a certificate for the name, wherever the name leads', async (test) => {
        const zoe = await Person.create(upstream, test.onTestFinished, { brokers: [ALPHA] });
        await zoe.writeLetters();
        const { settings, password } = zoe.mailbox;
        const host = 'mail.home.test';
        const mailbox = {
          password,
          settings: {
            ...settings,
            sending: { ...settings.sending, host },
            reading: { ...settings.reading, host },
          },
        };
        const gateway = gatewayFor(zoe, mailServersOnLoopback({ [host]: LOOPBACK }));
        expect(await sendAll(gateway, mailbox)).toMatchObject({ stopped: 'bad-certificate' });
        expect(await gateway.readReplies(person, mailbox, HELD)).toMatchObject({
          stopped: 'bad-certificate',
        });
        expect(zoe.delivered).toEqual([]);
      });

      it('is nowhere when no admin allowed the server', async (test) => {
        const zoe = await Person.create(upstream, test.onTestFinished, { brokers: [ALPHA] });
        await zoe.writeLetters();
        const logger = new RecordingLogger();
        const mailServers = new MailServerCheck({
          names: new FakeNameLookup().set('localhost', [LOOPBACK]),
          allowed: new FakeAllowedMailServers(),
          timers: new FakeTimers(),
          logger,
        });
        const gateway = gatewayFor(zoe, mailServers, logger);
        expect(await sendAll(gateway, zoe.mailbox)).toMatchObject({
          stopped: 'server-not-usable',
          sent: [],
          mayHaveGone: 'none',
        });
        expect(await gateway.readReplies(person, zoe.mailbox, HELD)).toMatchObject({
          stopped: 'server-not-usable',
        });
        expect(zoe.smtp.talk).toEqual([]);
        expect(logger.entries).toHaveLength(2);
        expect(logger.contains('localhost')).toBe(false);
      });
    },
  );
