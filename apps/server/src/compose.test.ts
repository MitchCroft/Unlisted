import { asAccountId, type Actor } from '@unlisted/core';
import { FakeClock, FakeNameLookup, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { compose, openRepositories, type Adapters } from './compose.js';
import { loadConfig } from './config.js';
import { fakeAdapters } from './test-support.js';

const SETTINGS = {
  BASE_URL: 'https://unlisted.example.org',
  DATA_ROOT: '/data',
  SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
};
const config = loadConfig(SETTINGS);

const adapters = {
  ...fakeAdapters(),
  names: new FakeNameLookup().set('mail.home', ['192.168.1.10']),
} satisfies Adapters;

const atHome = { host: 'mail.home', port: 587, use: 'sending' } as const;
const admin: Actor = {
  accountId: asAccountId('aaaaaaaa-0000-4000-8000-000000000001'),
  role: 'admin',
};

describe('[outbound-urls] the mail servers that the app may use', () => {
  it('has none on a private network as long as no admin has allowed one', async () => {
    const { mailServers } = compose(config, adapters);
    expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
  });

  it('asks the list in the database each time, and only an admin changes that', async () => {
    const { clock, timers } = { clock: new FakeClock(new Date(0)), timers: new FakeTimers() };
    const logger = new RecordingLogger();
    const options = { url: 'sqlite::memory:', appVersion: '0.0.0-test', clock, timers, logger };
    const repositories = await openRepositories(options);
    try {
      const { mailServers, mailServersForAdmins } = compose(config, {
        ...adapters,
        ...repositories,
      });
      expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
      await mailServersForAdmins.allow({ ...admin, role: 'user' }, atHome);
      expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
      expect(await mailServersForAdmins.allow(admin, atHome)).toEqual({ ok: true });
      expect(await mailServers.check([atHome])).toMatchObject({ usable: true });
      expect(await mailServers.check([{ ...atHome, port: 465 }])).toMatchObject({ usable: false });
      expect(await mailServersForAdmins.takeBack(admin, 1, 0)).toEqual({ ok: true });
      expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
    } finally {
      await repositories.close();
    }
  });

  it('cannot be opened with an environment variable', () => {
    // Whoever adds one that has to do with this has to look at #460 first.
    const names: string[] = [];
    const environment = new Proxy<Record<string, string | undefined>>(SETTINGS, {
      get: (target, name) => {
        names.push(String(name));
        return Reflect.get(target, name) as string | undefined;
      },
    });
    loadConfig(environment);
    expect(names).toContain('BASE_URL');
    expect(names.filter((name) => /MAIL|SMTP|IMAP|ALLOW|PRIVATE/.test(name)).sort()).toEqual([
      'ALLOW_HTTP_SIGN_IN',
      'MAIL_CERTIFICATES',
      // For messages through ntfy only, see the next test.
      'OUTBOUND_ALLOW',
    ]);
  });

  it('are not opened by the setting that allows servers for messages', async () => {
    const allowed = ['https://mail.home', 'http://mail.home:587', 'https://mail.home:587'];
    const settings = { ...SETTINGS, OUTBOUND_ALLOW: allowed.join() };
    const { mailServers } = compose(loadConfig(settings), adapters);
    expect(await mailServers.check([atHome])).toMatchObject({ usable: false });
  });
});
