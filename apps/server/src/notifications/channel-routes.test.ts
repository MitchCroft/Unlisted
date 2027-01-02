import {
  CredentialReader,
  KINDS_SENT_OUTSIDE,
  MOST_CHANNELS,
  OutsideMessages,
  asAccountId,
  type AccountId,
  type AddedChannelAnswer,
  type ChannelAnswer,
  type ChannelsAnswer,
  type ErrorAnswer,
  type TrailAnswer,
} from '@unlisted/core';
import { FakeNameLookup, FakeNtfyServer, SignInSetup } from '@unlisted/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';
import { as, fakeAdapters, origin, signedInByHeader } from '../test-support.js';
import { MOST_TESTS, TESTS_IN_MS } from './channel-tests.js';

/** The real channel, and a server on this machine in the place of ntfy. All data is synthetic. */

const actor = (digit: string) => ({
  accountId: asAccountId(`acc00000-0000-4000-8000-00000000000${digit}`),
  role: 'user' as const,
});
const [ann, ben] = [actor('1'), actor('2')];
const TOPIC = 'marker-of-a-topic';
const TOKEN = 'marker-of-a-token';
const PASSWORD = 'marker-of-a-password';
const SECRETS = [TOPIC, TOKEN, PASSWORD];
const FAILED_TEST_MS = 10_000;

const undo: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

async function world(settings: Readonly<Record<string, string>> = {}) {
  const ntfy = await FakeNtfyServer.start();
  undo.push(() => ntfy.stop());
  const setup = new SignInSetup();
  const { timers } = setup;
  const adapters = {
    ...fakeAdapters(setup),
    names: new FakeNameLookup()
      .set('localhost', ['127.0.0.1'])
      .set('inside.example.org', ['192.168.1.20']),
    actorSource: signedInByHeader([ann, ben]),
  };
  const config = loadConfig({
    BASE_URL: origin,
    DATA_ROOT: '/made-up-folder',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    OUTBOUND_ALLOW: ntfy.address,
    ...settings,
  });
  const container = compose(config, adapters);
  const { access, clock, logger, notifyChannels, secretBox } = container;
  const outside = new OutsideMessages({
    ...{ access, clock, logger, timers, baseUrl: origin },
    accounts: adapters.accountRepository,
    channels: adapters.channels,
    plugins: notifyChannels,
    secrets: new CredentialReader(adapters.credentialRepository, secretBox, logger),
  });
  const app = buildApp(container, { outside });
  undo.push(() => app.close());

  /** Everything that the server answered, for a look at what is in it. */
  const answers: string[] = [];
  const ask = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
    who: { readonly accountId: AccountId } = ann,
  ) => {
    const headers = as(who);
    const answer = await app.inject({ method, url, headers, ...(payload && { payload }) });
    answers.push(answer.body);
    return answer;
  };
  const add = async (typed: object = {}, who = ann) => {
    const its = { kind: 'ntfy', server: ntfy.address, topic: TOPIC, token: TOKEN, ...typed };
    const added = await ask('POST', '/api/channels', its, who);
    expect(added.statusCode).toBe(200);
    return added.json<AddedChannelAnswer>();
  };
  const list = async (who = ann) =>
    (await ask('GET', '/api/channels', undefined, who)).json<ChannelsAnswer>();
  /** Lets the time pass that a test message takes when it fails. */
  const test = async (id: string, who = ann) => {
    const asked = ask('POST', `/api/channels/${id}/test`, undefined, who);
    const over = asked.then(() => true);
    const isOver = () =>
      Promise.race([over, new Promise<false>((resolve) => setTimeout(resolve, 5, false))]);
    for (let tries = 0; tries < 200; tries += 1) {
      if (await isOver()) break;
      // Only the wait after a failure is left. The limits for a try that is on are two timers.
      if (timers.count === 1) await timers.advance(FAILED_TEST_MS);
    }
    return asked;
  };
  return { ...adapters, clock: setup.clock, timers, add, answers, ask, list, ntfy, test };
}

describe('[notify-settings] the channels of an account over HTTP', () => {
  it('are added, listed, switched off, chosen for and removed', async () => {
    const { add, ask, list, ntfy } = await world();
    const { channel, madeTopic } = await add();
    expect(madeTopic).toBeUndefined();
    expect(channel).toEqual({
      id: channel.id,
      ...{ kind: 'ntfy', isEnabled: true, kinds: KINDS_SENT_OUTSIDE, server: ntfy.address },
    });
    expect(await list()).toEqual({ channels: [channel], damaged: 0 });
    const url = `/api/channels/${channel.id}`;
    const choice = { isEnabled: false, kinds: ['job_failed', 'job_failed'] };
    expect((await ask('PUT', url, choice)).json<ChannelAnswer>()).toMatchObject({
      ...{ isEnabled: false, kinds: ['job_failed'] },
    });
    expect((await ask('PUT', url, { isEnabled: true })).json<ChannelAnswer>()).toMatchObject({
      ...{ isEnabled: true, kinds: ['job_failed'] },
    });
    expect((await ask('DELETE', url)).statusCode).toBe(204);
    expect((await ask('DELETE', url)).statusCode).toBe(404);
    expect((await list()).channels).toEqual([]);
  });

  it('[isolation-rule-6] never come back with a topic, a token or a password, whatever is asked', async () => {
    const { add, answers, ask, channels, list, logger, ntfy, test } = await world();
    const { channel } = await add();
    await add({ token: undefined, username: 'zoe', password: PASSWORD });
    // As another version could have left it there.
    await channels.add({
      ...{
        id: 'channel-older',
        accountId: ann.accountId,
        kind: 'ntfy',
        isEnabled: true,
        kinds: [],
      },
      settings: { server: ntfy.address, topic: TOPIC, token: TOKEN },
    });
    await list();
    const url = `/api/channels/${channel.id}`;
    await ask('PUT', url, { isEnabled: false });
    await ask('PUT', `${url}/target`, { server: ntfy.address, topic: TOPIC, token: TOKEN });
    await ask('PUT', `${url}/target`, {
      server: 'made-up',
      topic: TOPIC,
      token: `${TOKEN} ${TOPIC}`,
    });
    ntfy.refuses(403);
    await test(channel.id);
    expect((await list()).channels.some(({ failure }) => failure !== undefined)).toBe(true);
    const written = JSON.stringify([answers, logger.entries]);
    for (const secret of SECRETS) expect(written).not.toContain(secret);
  });

  it('shows a topic that the app made up once, and never again', async () => {
    const { add, answers, list, ntfy, test } = await world();
    const { channel, madeTopic = '' } = await add({ topic: undefined });
    expect(madeTopic).not.toBe('');
    answers.splice(0);
    await test(channel.id);
    expect(ntfy.messages).toMatchObject([{ topic: madeTopic }]);
    await list();
    expect(answers.join()).not.toContain(madeTopic);
  });

  it('say field by field what has to change, without repeating it', async () => {
    const { ask, list } = await world();
    const typed = { kind: 'ntfy', server: 'http://ntfy.example.org', topic: 'a b', password: 'x' };
    const refused = await ask('POST', '/api/channels', typed);
    expect(refused.statusCode).toBe(400);
    const { problems } = refused.json<ErrorAnswer>();
    expect(problems?.map(({ field }) => field)).toEqual(['server', 'topic', 'username']);
    const noServer = await ask('POST', '/api/channels', { kind: 'ntfy' });
    expect(noServer.json<ErrorAnswer>().problems).toMatchObject([{ field: 'server' }]);
    expect((await list()).channels).toEqual([]);
  });

  it('use the server of whoever runs the app, if there is one', async () => {
    const { add, list } = await world({ NTFY_SERVER: 'https://ntfy.example.org' });
    expect((await list()).appServer).toBe('https://ntfy.example.org');
    const { channel } = await add({ server: undefined });
    expect(channel.server).toBe('https://ntfy.example.org');
  });

  it('need the topic and the token again for a change, and keep the rest', async () => {
    const { add, ask, ntfy, test } = await world();
    const { channel } = await add();
    const url = `/api/channels/${channel.id}`;
    await ask('PUT', url, { kinds: ['credentials_failed'] });
    const without = await ask('PUT', `${url}/target`, { server: ntfy.address });
    expect(without.json<ErrorAnswer>().problems).toMatchObject([{ field: 'topic' }]);
    const changed = await ask('PUT', `${url}/target`, { server: ntfy.address, topic: 'another' });
    expect(changed.json<ChannelAnswer>()).toMatchObject({ kinds: ['credentials_failed'] });
    await test(channel.id);
    expect(ntfy.messages).toMatchObject([{ topic: 'another' }]);
    // The token was for the topic before, so it is gone.
    expect(ntfy.requests[0]?.headers.authorization).toBeUndefined();
  });

  it('are only so many', async () => {
    const { add, ask, ntfy } = await world();
    for (let count = 0; count < MOST_CHANNELS; count += 1) await add();
    const typed = { kind: 'ntfy', server: ntfy.address, topic: TOPIC };
    const refused = await ask('POST', '/api/channels', typed);
    expect([refused.statusCode, refused.json<ErrorAnswer>()]).toMatchObject([
      409,
      { reason: 'too-many-channels', details: { most: MOST_CHANNELS } },
    ]);
    await add({}, ben);
  });
});

describe('[notify-settings] a test message', () => {
  it('arrives with nothing but the name of the app, and says so', async () => {
    const { add, ntfy, test } = await world();
    const { channel } = await add();
    expect((await test(channel.id)).json()).toEqual({});
    expect(ntfy.messages).toEqual([
      {
        topic: TOPIC,
        ...{ title: 'Unlisted', message: 'This is a test from Unlisted.', priority: 3 },
        click: `${origin}/`,
      },
    ]);
  });

  it('[outbound-urls] says the same of a name that nobody knows as of one in the home network', async () => {
    const { add, channels, clock, list, test } = await world();
    const begun = clock.now();
    clock.advanceMs(34_567);
    const said: unknown[] = [];
    for (const name of ['inside', 'nobody']) {
      const { channel } = await add({ server: `https://${name}.example.org` });
      const { problem } = (await test(channel.id)).json<{ problem: string }>();
      const shown = (await list()).channels.find(({ id }) => id === channel.id);
      said.push([problem, shown?.failure?.problem]);
      // No second, which could say how long a try took.
      expect(shown?.failure?.at).toBe(begun.toISOString());
    }
    expect(said).toEqual([
      ['not-reached', 'not-reached'],
      ['not-reached', 'not-reached'],
    ]);
    expect((await channels.list(ann.accountId)).channels).toHaveLength(2);
  });

  it('has a limit for each account, also for a channel that is not there', async () => {
    const { add, ntfy, test, timers } = await world();
    const [{ channel }, other] = [await add(), await add({}, ben)];
    expect((await test('never-was')).statusCode).toBe(404);
    for (let count = 1; count < MOST_TESTS; count += 1) {
      expect((await test(channel.id)).statusCode).toBe(200);
    }
    const refused = await test(channel.id);
    expect([refused.statusCode, refused.json<ErrorAnswer>().reason]).toEqual([429, 'wait']);
    expect((await test('never-was')).statusCode).toBe(429);
    expect(ntfy.messages).toHaveLength(MOST_TESTS - 1);
    expect((await test(other.channel.id, ben)).statusCode).toBe(200);
    await timers.advance(TESTS_IN_MS);
    expect((await test(channel.id)).statusCode).toBe(200);
  });

  it('has the same limit when many are asked for at the same moment', async () => {
    const { add, ask, ntfy } = await world();
    const { channel } = await add();
    const answers = await Promise.all(
      Array.from({ length: MOST_TESTS + 3 }, () => ask('POST', `/api/channels/${channel.id}/test`)),
    );
    const count = (status: number) =>
      answers.filter(({ statusCode }) => statusCode === status).length;
    expect([count(200), count(429)]).toEqual([MOST_TESTS, 3]);
    expect(ntfy.messages).toHaveLength(MOST_TESTS);
  });

  it('says nothing of a channel that was changed while it was on its way', async () => {
    const { add, ask, list, ntfy, timers } = await world();
    const { channel } = await add();
    const url = `/api/channels/${channel.id}`;
    ntfy.hangs();
    const isAsked = ntfy.isAsked();
    const test = ask('POST', `${url}/test`);
    await isAsked;
    const entered = { server: ntfy.address, topic: 'another' };
    expect((await ask('PUT', `${url}/target`, entered)).statusCode).toBe(200);
    await timers.advance(FAILED_TEST_MS);
    const answer = await test;
    expect([answer.statusCode, answer.json<ErrorAnswer>().reason]).toEqual([409, 'changed-since']);
    expect((await list()).channels[0]?.failure).toBeUndefined();
  });
});

describe('[audit-channels] the trail of an account', () => {
  it('has each change of a channel, and nothing of what was typed', async () => {
    const { add, ask, auditRepository, logger, ntfy } = await world();
    const { channel } = await add();
    const url = `/api/channels/${channel.id}`;
    const target = { server: ntfy.address, topic: TOPIC, token: TOKEN };
    expect((await ask('PUT', `${url}/target`, target)).statusCode).toBe(200);
    expect((await ask('PUT', url, { isEnabled: false })).statusCode).toBe(200);
    for (const who of [ben, ann]) await ask('DELETE', url, undefined, who);

    const page = await ask('GET', '/api/account/trail');
    const { lines } = page.json<TrailAnswer>();
    expect(lines.map(({ by, what }) => [by, what])).toEqual(
      [
        { action: 'channel-removed', details: {} },
        { action: 'channel-switched', details: { on: false } },
        { action: 'channel-changed', details: {} },
        { action: 'channel-added', details: {} },
      ].map((what) => [{ is: 'you' }, what]),
    );
    expect((await ask('GET', '/api/account/trail', undefined, ben)).json()).toMatchObject({
      lines: [],
    });
    const stored = await auditRepository.page({ account: ann.accountId }, 10);
    const written = JSON.stringify([stored, logger.entries]);
    for (const typed of [...SECRETS, ntfy.address, channel.id])
      expect(written).not.toContain(typed);
  });
});

describe('[isolation-rule-2] the channels of an account', () => {
  it('are not there for another one, which can do nothing with them', async () => {
    const { add, ask, list, ntfy, test } = await world();
    const { channel } = await add();
    const url = `/api/channels/${channel.id}`;
    const answers = [
      await ask('PUT', url, { isEnabled: false }, ben),
      await ask('PUT', `${url}/target`, { server: ntfy.address, topic: 'mine' }, ben),
      await ask('DELETE', url, undefined, ben),
      await test(channel.id, ben),
    ];
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([404, 404, 404, 404]);
    expect((await list(ben)).channels).toEqual([]);
    expect((await list()).channels).toEqual([channel]);
    expect(ntfy.requests).toEqual([]);
  });
});
