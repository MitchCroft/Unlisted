import { describe, expect, it } from 'vitest';
import {
  FakeAllowedMailServers,
  FakeNameLookup,
  FakeTimers,
  RecordingLogger,
} from '@unlisted/testing';
import type { MailServerInUse } from '../ports/allowed-mail-servers.js';
import {
  LOOKUP_LIMIT_MS,
  MailServerCheck,
  MOST_ADDRESSES,
  NO_MAIL_SERVER_ALLOWED,
} from './mail-server-check.js';

const PUBLIC = ['198.17.0.1', '2606:4700::1'] as const;
const NAME = 'marker-name.example.org';
const REFUSED = {
  usable: false,
  message:
    'Unlisted cannot use this server. Check the name. If it is in your own network, your admin has to allow it.',
};

const sendingAt = (host: string, port = 587): MailServerInUse => ({ host, port, use: 'sending' });
const readingAt = (host: string, port = 993): MailServerInUse => ({ host, port, use: 'reading' });

function setUp() {
  const parts = {
    names: new FakeNameLookup().set(NAME, PUBLIC),
    allowed: new FakeAllowedMailServers(),
    timers: new FakeTimers(),
    logger: new RecordingLogger(),
  };
  return { ...parts, check: new MailServerCheck(parts) };
}

describe('[outbound-urls] a mail server on the internet', () => {
  it.each([sendingAt(NAME, 465), sendingAt(NAME, 587), readingAt(NAME, 993)])(
    'can be used for %j, at the addresses that were looked at',
    async (server) => {
      const { check, logger, timers } = setUp();
      expect(await check.check([server])).toEqual({
        usable: true,
        addresses: { [server.use]: PUBLIC },
      });
      expect(logger.entries).toEqual([]);
      expect(timers.count).toBe(0);
    },
  );

  it('can be used for sending and reading at once, each with its own addresses', async () => {
    const { check, names } = setUp();
    names.set('imap.example.org', ['198.17.0.2']);
    expect(await check.check([sendingAt(NAME), readingAt('imap.example.org')])).toEqual({
      usable: true,
      addresses: { sending: PUBLIC, reading: ['198.17.0.2'] },
    });
  });

  it('can be named by its address, which nobody has to look up', async () => {
    const { check, names } = setUp();
    expect(await check.check([sendingAt('198.17.0.1'), readingAt('2606:4700::1')])).toEqual({
      usable: true,
      addresses: { sending: ['198.17.0.1'], reading: ['2606:4700::1'] },
    });
    expect(names.asked).toEqual([]);
  });
});

describe('[outbound-urls] a mail server that is refused', () => {
  const UNUSUAL = 'the port is not a usual one for mail, and no admin allowed this server';
  const PRIVATE = 'an address of it is not on the internet, and no admin allowed this server';

  it.each<[what: string, server: MailServerInUse, reason: string]>([
    ['at a port for reading, to send', sendingAt(NAME, 993), UNUSUAL],
    ['at a port for sending, to read', readingAt(NAME, 587), UNUSUAL],
    ['at the old port for sending', sendingAt(NAME, 25), UNUSUAL],
    ['at the port for reading that begins without encryption', readingAt(NAME, 143), UNUSUAL],
    ['at the port of a website', sendingAt(NAME, 443), UNUSUAL],
    ['with a private address', sendingAt('192.168.1.10'), PRIVATE],
    ['with a private address, for reading', readingAt('fd00::10'), PRIVATE],
    ['on this machine', sendingAt('localhost'), PRIVATE],
    ['with one private address among others', sendingAt('mixed.example.org'), PRIVATE],
    ['with a name that is an address in an odd form', sendingAt('127.1'), 'it is no name and no'],
    ['with a name that nobody knows', sendingAt('nobody.example.org'), 'nobody knows its name'],
    ['with too many addresses', sendingAt('many.example.org'), 'its name has too many addresses'],
    ['with a name that fails', sendingAt('broken.example.org'), 'its name cannot be looked up'],
  ])('%s: one answer for all, and one entry in the log', async (_, server, reason) => {
    const { check, logger, names, timers } = setUp();
    names
      .set('localhost', ['127.0.0.1', '::1'])
      .set('mixed.example.org', [...PUBLIC, '10.0.0.7'])
      .set(
        'many.example.org',
        Array.from({ length: MOST_ADDRESSES + 1 }, (_each, at) => `198.17.0.${String(at)}`),
      )
      .set(
        'broken.example.org',
        Object.assign(new Error('queryA broken.example.org'), { code: 'EAI_AGAIN' }),
      );
    expect(await check.check([server])).toEqual({ ...REFUSED, use: server.use });
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A mail server cannot be used, so the app did not connect to it',
        fields: {
          use: server.use,
          reason: expect.stringContaining(reason) as string,
          problemCode: 'MAILBOX-10',
          ...(server.host.startsWith('broken') ? { error: 'Error', code: 'EAI_AGAIN' } : {}),
        },
      },
    ]);
    expect(logger.contains(server.host)).toBe(false);
    expect(logger.contains('example')).toBe(false);
    expect(timers.count).toBe(0);
  });

  it('can have as many addresses as the limit says', async () => {
    const { check, names } = setUp();
    const most = Array.from({ length: MOST_ADDRESSES }, (_, at) => `198.17.0.${String(at)}`);
    names.set(NAME, most);
    expect(await check.check([sendingAt(NAME)])).toMatchObject({ usable: true });
  });

  it('is looked up only when its name matters', async () => {
    const { check, names } = setUp();
    await check.check([sendingAt(NAME, 25), readingAt(NAME)]);
    expect(names.asked).toEqual([]);
  });

  it('refuses both when only the second one is refused', async () => {
    const { check, logger } = setUp();
    expect(await check.check([sendingAt(NAME), readingAt('10.0.0.1')])).toEqual({
      ...REFUSED,
      use: 'reading',
    });
    expect(logger.entries).toHaveLength(1);
  });
});

describe('[outbound-urls] a mail server that an admin allowed', () => {
  const home = sendingAt('mail.home', 2525);

  it.each([home, sendingAt('192.168.1.10'), readingAt('127.0.0.1', 143)])(
    'can be used, for %j',
    async (server) => {
      const { check, allowed, names } = setUp();
      names.set('mail.home', ['192.168.1.10']);
      allowed.allow(server);
      expect(await check.check([server])).toMatchObject({ usable: true });
    },
  );

  it.each<[what: string, server: MailServerInUse]>([
    ['at another port', sendingAt('mail.home', 587)],
    ['for reading', readingAt('mail.home', 2525)],
    ['under another name of the same machine', sendingAt('other.home', 2525)],
    ['by its address', sendingAt('192.168.1.10', 2525)],
  ])('is still refused %s', async (_, server) => {
    const { check, allowed, names } = setUp();
    names.set('mail.home', ['192.168.1.10']).set('other.home', ['192.168.1.10']);
    allowed.allow(home);
    expect(await check.check([server])).toMatchObject(REFUSED);
  });

  it('is refused again when the admin takes it back', async () => {
    const { check, allowed, names } = setUp();
    names.set('mail.home', ['192.168.1.10']);
    allowed.allow(home);
    expect(await check.check([home])).toMatchObject({ usable: true });
    allowed.takeBack(home);
    expect(await check.check([home])).toMatchObject(REFUSED);
  });

  it('is asked about in the form that is stored', async () => {
    const { check, allowed } = setUp();
    await check.check([readingAt('[FD00::1]')]);
    expect(allowed.asked).toEqual([readingAt('fd00::1')]);
  });

  it('is none at all until there is a list', async () => {
    const { check: _, ...parts } = setUp();
    parts.names.set('mail.home', ['192.168.1.10']);
    const check = new MailServerCheck({ ...parts, allowed: NO_MAIL_SERVER_ALLOWED });
    expect(await check.check([home])).toMatchObject(REFUSED);
    expect(await check.check([sendingAt(NAME)])).toMatchObject({ usable: true });
  });

  it('is not used when nobody can tell whether it is allowed', async () => {
    const { check: _, ...parts } = setUp();
    const allowed = { isAllowed: () => Promise.reject(new Error('made-up')) };
    const check = new MailServerCheck({ ...parts, allowed });
    await expect(check.check([sendingAt(NAME)])).rejects.toThrow('made-up');
  });
});

describe('[outbound-urls] a name that takes long to look up', () => {
  it('is refused after the time limit', async () => {
    const { check, names, timers, logger } = setUp();
    names.set('slow.example.org', 'silent');
    const answers: unknown[] = [];
    const asked = check.check([sendingAt('slow.example.org')]).then((it) => answers.push(it));
    await timers.advance(LOOKUP_LIMIT_MS - 1);
    expect(answers).toEqual([]);
    await timers.advance(1);
    await asked;
    expect(answers).toEqual([{ ...REFUSED, use: 'sending' }]);
    expect(logger.entries[0]?.fields).toMatchObject({
      reason: 'looking up its name takes too long',
    });
  });

  it.each(['before', 'during'])('ends at once when the job is told to stop %s it', async (when) => {
    const { check, names, timers, logger } = setUp();
    names.set('slow.example.org', 'silent');
    const job = new AbortController();
    if (when === 'before') job.abort();
    const asked = check.check([sendingAt('slow.example.org')], job.signal);
    job.abort();
    await expect(asked).rejects.toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
    expect(timers.count).toBe(0);
    expect(logger.entries).toEqual([]);
  });
});
