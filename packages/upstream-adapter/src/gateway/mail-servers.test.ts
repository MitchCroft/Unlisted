import {
  MailServerCheck,
  type MailServerInUse,
  type ReadRepliesResult,
  type SendResult,
} from '@unlisted/core';
import {
  EVERY_BROKER,
  FakeAllowedMailServers,
  FakeNameLookup,
  FakeTimers,
  HELD,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { MailEnvironment } from '../job-environment.js';
import { MAILBOX } from './every-method.test-helper.js';
import { mailServersIn } from './mail-servers.js';
import { answers, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

const NAME = 'marker-name.example.org';
const HOME: readonly MailServerInUse[] = [
  { host: NAME, port: 465, use: 'sending' },
  { host: NAME, port: 993, use: 'reading' },
];
const mailbox = {
  ...MAILBOX,
  settings: {
    ...MAILBOX.settings,
    sending: { ...MAILBOX.settings.sending, host: NAME },
    reading: { ...MAILBOX.settings.reading, host: NAME },
  },
};

/** The gateway with the real check of mail servers, and nothing allowed. */
function setUp(address: string) {
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_check_inbox: answers({ replies: [] }),
  });
  const allowed = new FakeAllowedMailServers();
  const names = new FakeNameLookup().set(NAME, [address]);
  Object.assign(scripted.parts, {
    mailServers: new MailServerCheck({
      names,
      allowed,
      timers: new FakeTimers(),
      logger: scripted.logger,
    }),
  });
  const { gateway } = scripted;
  const send = async (stop = HELD): Promise<SendResult> => {
    const { waiting: approved } = await gateway.readRecord(person);
    const options = { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
    return gateway.sendQueued(person, mailbox, options, stop);
  };
  const read = (stop = HELD): Promise<ReadRepliesResult> =>
    gateway.readReplies(person, mailbox, stop);
  return { scripted, allowed, names, send, read };
}

describe('[outbound-urls] a mail server that may not be used', () => {
  it.each(['send', 'read'] as const)(
    'starts nothing to %s, and leaves one entry in the log without its name',
    async (work) => {
      const { scripted, ...jobs } = setUp('192.168.1.10');
      expect(await jobs[work]()).toMatchObject({ stopped: 'server-not-usable' });
      expect(scripted.jobs).toBe(0);
      expect(scripted.mailCheck.asked).toEqual([]);
      expect(scripted.logger.entries).toEqual([
        {
          level: 'warn',
          message: 'A mail server cannot be used, so the app did not connect to it',
          fields: {
            use: 'sending',
            reason: 'an address of it is not on the internet, and no admin allowed this server',
            problemCode: 'MAILBOX-10',
          },
        },
      ]);
    },
  );

  it('loses no letter', async () => {
    const { scripted, send } = setUp('192.168.1.10');
    const before = await scripted.gateway.readRecord(person);
    expect(await send()).toMatchObject({ sent: [], bounced: [], refused: [], mayHaveGone: 'none' });
    expect(await scripted.gateway.readRecord(person)).toEqual(before);
  });

  it('starts nothing either when only the one for reading is refused', async () => {
    const { scripted, allowed, send, read } = setUp('192.168.1.10');
    allowed.allow(...HOME.slice(0, 1));
    expect(await send()).toMatchObject({ stopped: 'server-not-usable' });
    expect(await read()).toMatchObject({ stopped: 'server-not-usable' });
    expect(scripted.jobs).toBe(0);
  });
});

describe('[outbound-urls] a mail server that may be used', () => {
  it('is reached at the addresses that were looked at', async () => {
    const { scripted, read } = setUp('198.17.0.1');
    expect(await read()).not.toHaveProperty('stopped');
    expect(scripted.job?.mailAddresses).toEqual({
      sending: ['198.17.0.1'],
      reading: ['198.17.0.1'],
    });
  });

  it('is asked about before each job, so an admin can take it back', async () => {
    const { scripted, allowed, names, read } = setUp('192.168.1.10');
    allowed.allow(...HOME);
    await read();
    names.set(NAME, ['192.168.1.11']);
    await read();
    expect(scripted.jobs).toBe(2);
    expect(scripted.job?.mailAddresses?.reading).toEqual(['192.168.1.11']);
    for (const server of HOME) allowed.disallow(server);
    expect(await read()).toMatchObject({ stopped: 'server-not-usable' });
    expect(scripted.jobs).toBe(2);
  });
});

describe('[outbound-urls] a job that is told to stop while a name is looked up', () => {
  it.each(['send', 'read'] as const)('ends without starting anything to %s', async (work) => {
    const { scripted, names, ...jobs } = setUp('198.17.0.1');
    names.set(NAME, 'silent');
    const controller = new AbortController();
    const result = jobs[work]({ ...HELD, stop: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 20);
    expect(await result).toMatchObject({ stopped: 'interrupted' });
    expect(scripted.jobs).toBe(0);
  });
});

describe('[outbound-urls] the mail servers of a job', () => {
  it.each<[MailEnvironment, readonly MailServerInUse[]]>([
    [{}, []],
    [
      { FDB_SMTP_HOST: 'a.example.org', FDB_SMTP_PORT: '587' },
      [{ host: 'a.example.org', port: 587, use: 'sending' }],
    ],
    [
      {
        FDB_SMTP_HOST: 'a.example.org',
        FDB_SMTP_PORT: '465',
        FDB_IMAP_HOST: '[::1]',
        FDB_IMAP_PORT: '993',
      },
      [
        { host: 'a.example.org', port: 465, use: 'sending' },
        { host: '[::1]', port: 993, use: 'reading' },
      ],
    ],
  ])('for %j are %j', (mail, servers) => {
    expect(mailServersIn(mail)).toEqual(servers);
  });
});
