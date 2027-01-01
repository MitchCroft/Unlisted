import { asAccountId, type Actor } from '@unlisted/core';
import { FakeAllowedMailServers } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { as, fakeAdapters, fakeApp, origin, signedInByHeader } from '../test-support.js';

/** All data is synthetic. */
const admin: Actor = {
  accountId: asAccountId('aaaaaaaa-0000-4000-8000-000000000001'),
  role: 'admin',
};
const user: Actor = {
  accountId: asAccountId('aaaaaaaa-0000-4000-8000-000000000002'),
  role: 'user',
};
const LIST = '/api/admin/mail-servers';
const HOME = { host: 'marker-mail.example.org', port: 587, use: 'sending' } as const;
const SETTINGS = {
  username: 'somebody',
  sending: { host: HOME.host, port: HOME.port, security: 'starttls' },
  reading: { host: HOME.host, port: 993, security: 'ssl' },
};

function world() {
  const allowedMailServers = new FakeAllowedMailServers();
  const adapters = {
    ...fakeAdapters(),
    allowedMailServers,
    actorSource: signedInByHeader([admin, user]),
  };
  const app = buildApp(compose(fakeApp().container.config, adapters));
  const ask = (method: 'GET' | 'POST', url: string, payload?: object, who: Actor | null = admin) =>
    app.inject({
      ...{ method, url, headers: who === null ? { origin } : as(who) },
      ...(payload === undefined ? {} : { payload }),
    });
  const takeBack = (server: string, mailboxes: number, who: Actor | null = admin) =>
    ask('POST', `${LIST}/${server}/take-back`, { mailboxes }, who);
  return { allowedMailServers, ask, logger: adapters.logger, takeBack };
}

describe('[access] the routes of the list of allowed mail servers', () => {
  it.each([
    [403, user],
    [401, null],
  ])('answer %d to whoever is no admin, and change nothing', async (statusCode, who) => {
    const { allowedMailServers, ask, takeBack } = world();
    allowedMailServers.allow(HOME);
    const answers = [
      await ask('GET', LIST, undefined, who),
      await ask('POST', LIST, { ...HOME, port: 465 }, who),
      await takeBack('1', 0, who),
      await takeBack('999', 0, who),
    ];
    for (const answer of answers) {
      expect(answer.statusCode).toBe(statusCode);
      expect(answer.body).not.toContain('marker');
    }
    // The same words for a server that is there and for one that is not.
    expect(answers[2]?.body).toBe(answers[3]?.body);
    expect((await allowedMailServers.list()).servers).toMatchObject([{ number: 1, ...HOME }]);
  });
});

describe('[outbound-urls] the routes of the list of allowed mail servers', () => {
  it('add a server and show it, with the number of mailboxes', async () => {
    const { allowedMailServers, ask } = world();
    expect((await ask('GET', LIST)).json()).toEqual({ servers: [], unreadable: [] });
    expect((await ask('POST', LIST, HOME)).statusCode).toBe(204);
    allowedMailServers.mailboxes.push(SETTINGS);
    allowedMailServers.allow({ ...HOME, port: 443 });
    expect((await ask('GET', LIST)).json()).toEqual({
      servers: [{ number: 1, ...HOME, mailboxes: 1 }],
      unreadable: [2],
    });
  });

  it.each([
    ['port', { ...HOME, port: 443 }, 'websites'],
    ['port', { ...HOME, port: 80 }, 'websites'],
    // The one that the app itself has.
    ['port', { ...HOME, port: 3000 }, 'itself'],
    ['host', { ...HOME, host: 'http://marker-mail.example.org' }, 'Enter only the name'],
  ])('say at the field %s why a server is refused: %j', async (field, body, words) => {
    const { allowedMailServers, ask, logger } = world();
    const answer = await ask('POST', LIST, body);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toMatchObject({
      problems: [{ field, message: expect.stringContaining(words) as string }],
    });
    expect(answer.body).not.toContain('marker');
    expect(logger.contains('marker')).toBe(false);
    expect((await allowedMailServers.list()).servers).toEqual([]);
  });

  it('refuse another use, and a field that is not known', async () => {
    const { ask } = world();
    expect((await ask('POST', LIST, { ...HOME, use: 'both' })).statusCode).toBe(400);
    expect((await ask('POST', LIST, { ...HOME, note: 'x' })).statusCode).toBe(400);
    expect((await ask('POST', LIST, { host: HOME.host, port: 587 })).statusCode).toBe(400);
  });

  it('take a server back only with the number of mailboxes that use it now', async () => {
    const { allowedMailServers, takeBack } = world();
    allowedMailServers.allow(HOME);
    allowedMailServers.mailboxes.push(SETTINGS, SETTINGS);
    const no = await takeBack('1', 1);
    expect(no.statusCode).toBe(409);
    expect(no.json()).toMatchObject({ reason: 'confirm-take-back', details: { mailboxes: 2 } });
    expect(await allowedMailServers.isAllowed(HOME)).toBe(true);
    expect((await takeBack('1', 2)).statusCode).toBe(204);
    expect(await allowedMailServers.isAllowed(HOME)).toBe(false);
    expect((await takeBack('1', 2)).statusCode).toBe(404);
  });

  it.each(['0', '-1', '1.0', '01', '1e0', 'abc', '99999999999999999999'])(
    'know no server with the number %j',
    async (number) => {
      const { allowedMailServers, takeBack } = world();
      allowedMailServers.allow(HOME);
      expect((await takeBack(number, 0)).statusCode).toBe(404);
      expect(await allowedMailServers.isAllowed(HOME)).toBe(true);
    },
  );
});
