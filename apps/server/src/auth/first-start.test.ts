import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOOR_ADDRESS, ROUTES, type Secret, type Timers } from '@unlisted/core';
import { NodeTimers } from '@unlisted/jobs';
import { FakeClock, FakeTimers, RecordingLogger, type FakeOidcService } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { RandomUuidGenerator, jobAdaptersFor, openRepositories } from '../compose.js';
import { loadConfig, type Environment } from '../config.js';
import { startServer, type RunningServer } from '../start-server.js';
import { origin } from '../test-support.js';
import { LOGIN_COOKIE, namesHere, settingsFor, startService } from './service-world.test-helper.js';

/**
 * The very first start with a sign-in service, one test for each row of the table in #164. The whole server
 * with a real database, asked over HTTP. All data is synthetic.
 */
const ADMINS = { OIDC_ADMIN_GROUP: 'unlisted-admins' };
const NO_PASSWORDS = { PASSWORD_SIGN_IN: 'false' };
const WITH_ACCOUNTS = { OIDC_AUTO_ACCOUNTS: 'true' };

let folder: string;
let service: FakeOidcService;
let logger: RecordingLogger;
let codes: string[];
let running: RunningServer | undefined;
let clock: FakeClock;
let timers: Timers;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unlisted-first-start-'));
  service = await startService();
  codes = [];
  clock = new FakeClock(new Date('2027-01-01T00:00:00Z'));
  timers = new FakeTimers();
});
afterEach(async () => {
  await running?.stop();
  running = undefined;
  await service.stop();
  await rm(folder, { recursive: true, force: true });
});

async function start(settings: Environment, port = 0): Promise<void> {
  await running?.stop();
  running = undefined;
  logger = new RecordingLogger();
  const config = loadConfig({
    BASE_URL: origin,
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: `sqlite:${join(folder, 'unlisted.db')}`,
    LISTEN_ADDRESS: '127.0.0.1',
    ...settingsFor(service),
    ...settings,
  });
  running = await startServer(
    { ...config, port },
    {
      clock,
      timers,
      logger,
      alwaysLogger: logger,
      ids: new RandomUuidGenerator(),
      names: namesHere(),
      ...jobAdaptersFor(config),
      appVersion: '0.0.0-test',
      openDatabase: openRepositories,
      findJobLimits: () => Promise.resolve({ kind: 'full' }),
      checkUpstream: () => Promise.resolve(),
      showSetupCode: (code: Secret) => {
        codes.push(code.reveal());
      },
    },
  );
}

/** A browser, as far as these tests need one. */
class Visitor {
  private readonly cookies = new Map<string, string>();
  private pageToken: string | undefined;

  async ask(method: string, url: string, body?: object): Promise<Response> {
    const response = await fetch(`${running?.address ?? ''}${url}`, {
      method,
      redirect: 'manual',
      headers: {
        cookie: [...this.cookies].map((pair) => pair.join('=')).join('; '),
        ...(method === 'GET' ? {} : { origin }),
        ...(this.pageToken === undefined ? {} : { 'x-csrf-token': this.pageToken }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (line.includes('Max-Age=0')) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    this.pageToken = response.headers.get('x-csrf-token') ?? this.pageToken;
    return response;
  }

  /** Goes to the service and comes back, as a real browser does. Gives where it is sent to. */
  async comeFromService(): Promise<string | null> {
    const pressed = await this.ask('POST', ROUTES.beginAtService.url);
    const { goTo } = (await pressed.json()) as { goTo: string };
    expect(this.cookies.has(LOGIN_COOKIE)).toBe(true);
    const sentBack = await fetch(goTo, { redirect: 'manual' });
    const back = new URL(sentBack.headers.get('location') ?? '');
    expect(back.origin).toBe(origin);
    const answer = await this.ask('GET', `${back.pathname}${back.search}`);
    return answer.headers.get('location');
  }

  signIn(): Promise<Response> {
    return this.ask('POST', ROUTES.signIn.url, {
      ...{ email: 'dia@example.org', password: 'a long password' },
    });
  }

  async status(): Promise<number> {
    return (await this.ask('GET', ROUTES.whoIsSignedIn.url)).status;
  }

  async who(): Promise<unknown> {
    return (await this.ask('GET', ROUTES.whoIsSignedIn.url)).json();
  }

  useCode(code: string, more: object = {}): Promise<Response> {
    return this.ask('POST', ROUTES.makeFirstAdmin.url, {
      ...more,
      ...{ code, displayName: 'Dia Example', email: 'dia@example.org' },
      password: 'a long password',
    });
  }
}

const door = async (): Promise<unknown> => (await new Visitor().ask('GET', DOOR_ADDRESS)).json();
const comes = (sub: string, groups?: readonly string[]): void => {
  service.person = { ...service.person, sub, email: `${sub}@example.org`, groups };
};
const IN_GROUP = ['staff', 'unlisted-admins'];
const START_CHECK = '/admin/start-check';
const SERVICE = { name: 'Our home' };

describe('[first-start] with a sign-in service', { timeout: 30_000 }, () => {
  it('and a group for admins, and no passwords: whoever of that group comes first', async () => {
    await start({ ...ADMINS, ...NO_PASSWORDS });
    expect(codes).toEqual([]);
    expect(JSON.stringify(logger.entries)).not.toMatch(/setup.?(code|token)|the code/i);
    const closed = {
      ...{ needsFirstAdmin: false, takesCode: false, takesPasswords: false, needsHttps: false },
      service: SERVICE,
    };
    expect(await door()).toEqual(closed);
    expect((await new Visitor().useCode('made-up')).status).toBe(409);

    // Somebody else who is earlier gets an ordinary account.
    comes('bea', ['staff']);
    const bea = new Visitor();
    expect(await bea.comeFromService()).toBe('/');
    expect(await bea.who()).toMatchObject({ email: 'bea@example.org', role: 'user' });

    comes('ada', IN_GROUP);
    const ada = new Visitor();
    expect(await ada.comeFromService()).toBe(START_CHECK);
    expect(await ada.who()).toMatchObject({
      ...{ email: 'ada@example.org', role: 'admin' },
      // For the page about the own account: there is no password to change.
      signedInWith: 'service',
      canChangePassword: false,
    });
    expect(await door()).toEqual(closed);
  });

  /** Whether the log says how the first admin can come through the service. */
  const saysHow = (): boolean =>
    logger.entries.some(({ message }) => /OIDC_ADMIN_GROUP.*OIDC_AUTO_ACCOUNTS/.test(message));

  it.each([
    ['as it is when nothing is set', {}],
    ['switched off', { OIDC_AUTO_ACCOUNTS: 'false' }],
  ])(
    'and a group for admins, and passwords: the same, or with the code until there is one (accounts %s)',
    async (_, accounts) => {
      const settings = { ...ADMINS, ...accounts };
      await start(settings);
      expect(codes).toHaveLength(1);
      expect(saysHow()).toBe(true);
      const open = {
        ...{ needsFirstAdmin: true, takesCode: true, takesPasswords: true, needsHttps: false },
        service: SERVICE,
      };
      expect(await door()).toEqual(open);
      // Nobody else gets an account by it.
      comes('bea', ['staff']);
      expect(await new Visitor().comeFromService()).toBe('/?service=no-account');

      comes('ada', IN_GROUP);
      const ada = new Visitor();
      expect(await ada.comeFromService()).toBe(START_CHECK);
      expect(await ada.who()).toMatchObject({ role: 'admin' });
      const settled = { ...open, needsFirstAdmin: false, takesCode: false };
      expect(await door()).toEqual(settled);
      expect((await new Visitor().useCode(codes[0] ?? '')).status).toBe(409);

      // From now on the setting decides, also about the group for admins.
      comes('cleo', IN_GROUP);
      expect(await new Visitor().comeFromService()).toBe('/?service=no-account');

      // After a restart the code is a way back in, and nobody is told that an admin is missing.
      await start(settings);
      expect(codes).toHaveLength(2);
      expect(saysHow()).toBe(false);
      expect(await new Visitor().comeFromService()).toBe('/?service=no-account');
      expect(await door()).toEqual({ ...settled, takesCode: true });
      expect((await new Visitor().useCode(codes[1] ?? '')).status).toBe(204);
      expect(await door()).toEqual(settled);
    },
  );

  it('and every admin comes through it: the code leads back in, also with the address of one of them', async () => {
    await start({ ...ADMINS, ...WITH_ACCOUNTS });
    comes('dia', IN_GROUP);
    const fromService = new Visitor();
    expect(await fromService.comeFromService()).toBe(START_CHECK);
    const before = await fromService.who();

    // The service does not answer any more, and only its admins are there.
    await start({ ...ADMINS, ...WITH_ACCOUNTS });
    service.answersWith('/token', (_request, response) => {
      response.writeHead(503).end();
    });
    expect(await new Visitor().comeFromService()).toBe('/?service=not-possible');
    const dia = new Visitor();
    const asks = await dia.useCode(codes[1] ?? '');
    expect(asks.status).toBe(409);
    expect(await asks.json()).toMatchObject({ reason: 'will-be-second-account' });
    expect(await door()).toMatchObject({ takesCode: true });
    expect((await dia.useCode(codes[1] ?? '', { evenIfSecond: true })).status).toBe(204);
    expect((await dia.signIn()).status).toBe(200);
    expect(await dia.who()).toMatchObject({ email: 'dia@example.org', role: 'admin' });
    expect(await dia.who()).not.toMatchObject({ id: (before as { id: string }).id });
    expect(await door()).toMatchObject({ takesCode: false });
    // The other one is as it was.
    service.answersWith('/token', undefined);
    const back = new Visitor();
    expect(await back.comeFromService()).toBe('/');
    expect(await back.who()).toEqual(before);
  });

  it('and the code was used first: then nobody of the group gets an account by it', async () => {
    await start(ADMINS);
    expect((await new Visitor().useCode(codes[0] ?? '')).status).toBe(204);
    comes('ada', IN_GROUP);
    expect(await new Visitor().comeFromService()).toBe('/?service=no-account');
  });

  it('and accounts for everybody, or no group for admins: the log says nothing about it', async () => {
    for (const settings of [{ ...ADMINS, ...WITH_ACCOUNTS }, {}, { ...ADMINS, ...NO_PASSWORDS }]) {
      await start(settings);
      expect(saysHow()).toBe(false);
    }
  });

  it('and no group for admins, and passwords: only whoever has the code', async () => {
    await start(WITH_ACCOUNTS);
    const ada = new Visitor();
    comes('ada', IN_GROUP);
    expect(await ada.comeFromService()).toBe('/');
    expect(await ada.who()).toMatchObject({ role: 'user' });
    expect(await door()).toMatchObject({ needsFirstAdmin: true, takesCode: true });
    expect((await ada.ask('GET', `${ROUTES.startCheck.url}?openedAt=${origin}`)).status).toBe(403);

    expect((await new Visitor().useCode(codes[0] ?? '')).status).toBe(204);
    expect(await door()).toMatchObject({ needsFirstAdmin: false, takesCode: false });
    expect(await ada.who()).toMatchObject({ role: 'user' });
  });

  it('and no group for admins, and no passwords: the app does not start', async () => {
    await expect(start(NO_PASSWORDS)).rejects.toThrow(/PASSWORD_SIGN_IN.*OIDC_ADMIN_GROUP/s);
    expect(running).toBeUndefined();
  });
});

describe('[auth-config] settings with which nobody could get in', () => {
  it.each([
    { PASSWORD_SIGN_IN: 'false', OIDC_ISSUER: '', OIDC_CLIENT_ID: '', OIDC_CLIENT_SECRET: '' },
    { PASSWORD_SIGN_IN: 'false' },
    { PASSWORD_SIGN_IN: 'false', ...ADMINS, OIDC_AUTO_ACCOUNTS: 'false' },
    { OIDC_CLIENT_SECRET: '' },
  ])('leave the port as it was (%#)', async (settings) => {
    // One that is free at this moment.
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const address = probe.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    probe.close();
    await once(probe, 'close');
    await expect(start(settings, port)).rejects.toThrow(/START-3[34]|OIDC_/);
    await expect(fetch(`http://127.0.0.1:${String(port)}/healthz`)).rejects.toThrow();
  });
});

describe('[auth-config] switching a way to sign in off', { timeout: 30_000 }, () => {
  /** What the log says about accounts that nobody can sign in to. */
  const stranded = () =>
    logger.entries.filter(({ fields }) => fields['problemCode'] === 'START-36');
  const passwordsOn = { ...ADMINS, ...WITH_ACCOUNTS };
  const passwordsOff = { ...ADMINS, ...NO_PASSWORDS };
  const noService = {
    OIDC_ISSUER: undefined,
    OIDC_CLIENT_ID: undefined,
    OIDC_CLIENT_SECRET: undefined,
    OIDC_NAME: undefined,
    OIDC_ALLOW_HTTP: undefined,
    OIDC_ALLOW_PRIVATE_ADDRESS: undefined,
  };

  /** Dia is the admin with a password, and Ada comes through the service. */
  async function withBoth(): Promise<{ readonly dia: Visitor; readonly ada: Visitor }> {
    await start(passwordsOn);
    const [dia, ada] = [new Visitor(), new Visitor()];
    expect((await dia.useCode(codes[0] ?? '')).status).toBe(204);
    expect((await dia.signIn()).status).toBe(200);
    comes('ada', ['staff']);
    expect(await ada.comeFromService()).toBe('/');
    expect([await dia.status(), await ada.status()]).toEqual([200, 200]);
    return { dia, ada };
  }

  it('ends the sessions that began with a password, and the way back is to switch it on', async () => {
    const { dia, ada } = await withBoth();
    expect(stranded()).toEqual([]);
    await start(passwordsOff);
    expect([await dia.status(), await ada.status()]).toEqual([401, 200]);
    expect(stranded()).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('PASSWORD_SIGN_IN') as unknown,
        fields: { problemCode: 'START-36', accounts: 1 },
      },
    ]);
    // Her address has an account, so the service alone does not help her, and no code is made.
    comes('dia', IN_GROUP);
    expect(await dia.comeFromService()).toBe('/?service=address-taken');
    expect(codes).toHaveLength(1);

    await start(passwordsOn);
    expect(stranded()).toEqual([]);
    // The old session does not come back, and the account is as it was.
    expect([await dia.status(), await ada.status()]).toEqual([401, 200]);
    expect((await dia.signIn()).status).toBe(200);
    expect(await dia.who()).toMatchObject({ email: 'dia@example.org', role: 'admin' });
  });

  it('[account-link] leaves whoever has a password a way in: it connects the account once', async () => {
    const { dia } = await withBoth();
    await start(passwordsOff);
    expect(stranded()).toHaveLength(1);
    comes('dia', IN_GROUP);
    await dia.comeFromService();
    const connected = await dia.ask('POST', ROUTES.connectAndSignIn.url, {
      password: 'a long password',
    });
    expect(connected.status).toBe(204);
    expect(await dia.who()).toMatchObject({ email: 'dia@example.org', role: 'admin' });
    await start(passwordsOff);
    expect(stranded()).toEqual([]);
    expect(await new Visitor().comeFromService()).toBe('/');
  });

  it('ends the sessions from the service when it is taken out of the settings', async () => {
    const { dia, ada } = await withBoth();
    await start(noService);
    expect([await dia.status(), await ada.status()]).toEqual([200, 401]);
    expect(stranded()).toEqual([]);
    await start(passwordsOn);
    expect([await dia.status(), await ada.status()]).toEqual([200, 401]);
    comes('ada', ['staff']);
    expect(await ada.comeFromService()).toBe('/');
  });
});

describe('[auth-config] another sign-in service than before', { timeout: 30_000 }, () => {
  const ofAnother = () =>
    logger.entries.filter(({ fields }) => fields['problemCode'] === 'START-37');

  it('is noticed at each start, with the number of accounts, and the way back is the old one', async () => {
    const former = service;
    const next = await startService();
    onTestFinished(() => next.stop());
    const settings = { ...ADMINS, ...WITH_ACCOUNTS };
    await start(settings);
    await new Visitor().useCode(codes[0] ?? '');
    const ada = new Visitor();
    comes('ada', IN_GROUP);
    expect(await ada.comeFromService()).toBe('/admin/start-check');
    const before = await ada.who();
    expect(ofAnother()).toEqual([]);

    await start({ ...settings, ...settingsFor(next) });
    expect(ofAnother()).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('OIDC_ISSUER') as unknown,
        fields: { problemCode: 'START-37', accounts: 1 },
      },
    ]);
    // Somebody else may have that address there. So nobody gets her account, and no second one is made.
    next.person = former.person;
    const there = new Visitor();
    expect(await there.comeFromService()).toBe('/?service=address-taken');
    expect(await there.status()).toBe(401);
    const tried = await there.ask('POST', ROUTES.connectAndSignIn.url, { password: 'made-up' });
    expect(tried.status).toBe(403);

    await start(settings);
    expect(ofAnother()).toEqual([]);
    const back = new Visitor();
    expect(await back.comeFromService()).toBe('/');
    expect(await back.who()).toEqual(before);
  });
});

describe('[auth-config] a service that is asked without encryption', { timeout: 30_000 }, () => {
  const warnings = () => logger.entries.filter(({ level }) => level === 'warn');

  it('is named in the log at each start, and nobody asks it before somebody signs in', async () => {
    for (let times = 0; times < 2; times += 1) {
      await start({});
      expect(warnings()).toEqual([
        {
          level: 'warn',
          message: expect.stringContaining('OIDC_ALLOW_HTTP') as unknown,
          fields: { problemCode: 'START-35' },
        },
      ]);
    }
    expect(service.asked).toEqual([]);
  });

  it('is not what an https address is, whatever the setting says', async () => {
    await start({ OIDC_ISSUER: 'https://id.example.org/' });
    expect(warnings()).toEqual([]);
  });
});

describe('[service-sessions] a start with somebody signed in', { timeout: 30_000 }, () => {
  const warnings = () => logger.entries.filter(({ level }) => level === 'warn').slice(1);
  const MINUTE = 60_000;

  it('keeps them signed in, and the service is asked about them as before', async () => {
    await start({ ...ADMINS, ...NO_PASSWORDS });
    comes('ada', IN_GROUP);
    const ada = new Visitor();
    await ada.comeFromService();
    for (let times = 0; times < 2; times += 1) {
      await start({ ...ADMINS, ...NO_PASSWORDS });
      clock.advanceMs(20 * MINUTE);
      expect(await ada.who()).toMatchObject({ role: 'admin' });
    }
    expect(service.asked.filter((path) => path === '/token')).toHaveLength(3);
    service.takeBackRefreshTokens();
    clock.advanceMs(20 * MINUTE);
    expect(await ada.status()).toBe(401);
    expect(warnings()).toMatchObject([{ fields: { problemCode: 'SIGNIN-15' } }]);
  });

  it('says so when the service gave no refresh token the last time, and does not ask it', async () => {
    service.metadata = { scopes_supported: ['openid', 'email', 'profile'] };
    await start(WITH_ACCOUNTS);
    await new Visitor().comeFromService();
    const asked = service.asked.length;
    await start(WITH_ACCOUNTS);
    expect(warnings()).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('refresh token') as unknown,
        fields: { problemCode: 'SIGNIN-14' },
      },
    ]);
    expect(service.asked).toHaveLength(asked);
    service.metadata = {};
    clock.advanceMs(MINUTE);
    await new Visitor().comeFromService();
    await start(WITH_ACCOUNTS);
    expect(warnings()).toEqual([]);
  });

  it('with another SECRET_KEY has them sign in again, and nothing else is lost', async () => {
    await start(WITH_ACCOUNTS);
    const ada = new Visitor();
    await ada.comeFromService();
    await start({ ...WITH_ACCOUNTS, SECRET_KEY: Buffer.alloc(32, 2).toString('base64') });
    expect(await ada.status()).toBe(200);
    clock.advanceMs(20 * MINUTE);
    expect(await ada.status()).toBe(401);
    expect(warnings()).toMatchObject([{ fields: { problemCode: 'KEY-01' } }]);
    expect(await ada.comeFromService()).toBe('/');
    clock.advanceMs(20 * MINUTE);
    expect(await ada.status()).toBe(200);
  });

  it('can be stopped while the service does not answer', async () => {
    timers = new NodeTimers();
    await start(WITH_ACCOUNTS);
    const ada = new Visitor();
    await ada.comeFromService();
    clock.advanceMs(20 * MINUTE);
    service.hangsAt('/token');
    // She does not have to wait for that answer, and the question goes on.
    expect(await ada.status()).toBe(200);
    expect(service.asked.at(-1)).toBe('/token');
    await running?.stop();
    running = undefined;
    // What comes of the question now is for nobody any more.
    await service.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
    expect(warnings()).toEqual([]);
  });
});

describe('[first-start] from the first sign-in to the set-up', { timeout: 30_000 }, () => {
  it('is the same way as with a password: the check, and then the details', async () => {
    await start({ ...ADMINS, ...NO_PASSWORDS });
    comes('ada', IN_GROUP);
    const ada = new Visitor();
    expect(await ada.comeFromService()).toBe(START_CHECK);

    const check = await ada.ask('GET', `${ROUTES.startCheck.url}?openedAt=${origin}`);
    expect(await check.json()).toMatchObject({
      points: expect.arrayContaining([{ what: 'service', state: 'right' }]) as unknown,
    });

    expect(await (await ada.ask('GET', ROUTES.people.url)).json()).toMatchObject({ people: [] });
    // The address of the service is only a suggestion: letters can go out with another one.
    const details = {
      ...{ name: 'Ada Example', email: 'other@example.org', city: 'Leeds' },
      ...{ country: 'United Kingdom', place: 'uk' },
    };
    // The page asks that first, and gets what it has to bring along with each change.
    expect(await ada.who()).toMatchObject({ email: 'ada@example.org' });
    const added = await ada.ask('POST', ROUTES.addPerson.url, { displayName: 'Ada', details });
    expect(added.status).toBe(200);
    expect(await ada.who()).toMatchObject({ email: 'ada@example.org' });
    expect(await (await ada.ask('GET', ROUTES.people.url)).json()).toMatchObject({
      people: [{ displayName: 'Ada' }],
    });
    // The next time leads to where everybody begins.
    expect(await ada.comeFromService()).toBe('/');
  });
});
