import type { ServerResponse } from 'node:http';
import { inspect } from 'node:util';
import { Secret, StopSwitch, describeError } from '@unlisted/core';
import { FakeNtfyServer } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_LIMIT_MS, LARGEST_ANSWER_BYTES } from './ntfy-channel.js';
import { channelFor, failureOf, message, targetOf } from './ntfy-setup.test-helper.js';

/** All data is synthetic. */
const MARKER = 'marker-of-a-secret';
const servers: FakeNtfyServer[] = [];
const startServer = async (
  ...options: Parameters<typeof FakeNtfyServer.start>
): Promise<FakeNtfyServer> => {
  const server = await FakeNtfyServer.start(...options);
  servers.push(server);
  return server;
};
let server: FakeNtfyServer;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const each of servers.splice(0)) await each.stop();
});
const typed = (more: Readonly<Record<string, string>> = {}) => ({
  server: server.address,
  topic: 'made-up-topic',
  ...more,
});
const basic = (text: string): string => `Basic ${Buffer.from(text).toString('base64')}`;

describe('[notify-ntfy] a message', () => {
  it('goes to its topic with fixed words, how much it matters and the link, and nothing else', async () => {
    const { channel } = channelFor(server);
    const target = targetOf(channel, typed());
    await channel.send(target, message, new StopSwitch());
    expect(server.messages).toEqual([
      {
        topic: 'made-up-topic',
        title: 'Unlisted',
        message: '2 companies did not answer in time.',
        priority: 4,
        click: 'https://unlisted.example.org/messages/0c6d3b1e-5f0a-4b7e-9d53-000000000001',
      },
    ]);
  });

  it('says what it is made of and nothing of who sends it, and has no secret in its address', async () => {
    const { channel } = channelFor(server);
    await failureOf(channel, targetOf(channel, typed({ token: 'made-up-token' })));
    const [request] = server.requests;
    expect(request).toMatchObject({ method: 'POST', path: '/' });
    expect(Object.keys(request?.headers ?? {}).sort()).toEqual([
      'accept-encoding',
      'authorization',
      'connection',
      'content-length',
      'content-type',
      'host',
    ]);
  });

  it.each([
    ['info', 3],
    ['warning', 4],
    ['critical', 5],
  ] as const)('that is %s has priority %d', async (severity, priority) => {
    const { channel } = channelFor(server);
    await channel.send(targetOf(channel, typed()), { ...message, severity }, new StopSwitch());
    expect(server.messages).toMatchObject([{ priority }]);
  });

  it.each<[string, Readonly<Record<string, string>>, string | undefined]>([
    ['with a token', { token: 'made-up-token' }, 'Bearer made-up-token'],
    ['with a name and a password', { username: 'zoe', password: 'pä:ss' }, basic('zoe:pä:ss')],
    ['with neither', {}, undefined],
  ])('signs in %s', async (_how, more, authorization) => {
    const { channel } = channelFor(server);
    server.insistsOn = authorization;
    expect(await failureOf(channel, targetOf(channel, typed(more)))).toBeUndefined();
    expect(server.requests[0]?.headers.authorization).toBe(authorization);
  });
});

describe('[notify-ntfy] what somebody types for a channel', () => {
  const channelWith = (more: Parameters<typeof channelFor>[1] = {}) =>
    channelFor(server, more).channel;

  it('is stored with the address alone in plain sight', () => {
    const more = { topic: `${MARKER}-topic`, token: `${MARKER}-token` };
    const prepared = channelWith().prepare(typed(more), 'new');
    expect(prepared).toMatchObject({ ok: true, settings: { server: server.address }, made: {} });
    expect(prepared.ok && Object.keys(prepared.settings)).toEqual(['server']);
    expect(inspect(prepared, { depth: Infinity, showHidden: true })).not.toContain(MARKER);
    const secret = prepared.ok ? prepared.secret?.reveal() : undefined;
    expect(JSON.parse(secret ?? '')).toEqual({
      server: server.address,
      ...more,
    });
  });

  it('can leave the topic out. Each channel then gets its own, which is random and shown once', () => {
    const channel = channelWith();
    const [one, two] = [1, 2].map(() => channel.prepare({ server: server.address }, 'new'));
    for (const [prepared, topic] of [
      [one, 'token-1'],
      [two, 'token-2'],
    ] as const) {
      const { secret, made } = prepared?.ok === true ? prepared : {};
      expect(made?.['topic']?.reveal()).toBe(topic);
      expect(secret?.reveal()).toContain(topic);
    }
  });

  it('names the server of the app, or none: nothing is filled in', () => {
    const none = { ok: false, problems: [{ field: 'server' }] };
    expect(channelWith().prepare({}, 'new')).toMatchObject(none);
    const appServer = 'https://ntfy.example.org';
    expect(channelWith({ appServer }).prepare({}, 'new')).toMatchObject({
      ok: true,
      settings: { server: appServer },
    });
  });

  it('has to be complete for a change: the topic is asked for again, and so is the server', () => {
    const channel = channelWith({ appServer: 'https://ntfy.example.org' });
    const change = (fields: Readonly<Record<string, string>>) => channel.prepare(fields, 'change');
    expect(change({ server: server.address })).toMatchObject({
      ok: false,
      problems: [{ field: 'topic' }],
    });
    expect(change({ topic: 'x' })).toMatchObject({ ok: false, problems: [{ field: 'server' }] });
    expect(change(typed())).toMatchObject({ ok: true, made: {} });
  });

  it.each([
    ['server', 'my.ntfy.example.org'],
    ['server', 'https://ntfy.example.org/my-topic'],
    ['server', `https://${MARKER}@ntfy.example.org`],
    ['server', 'ftp://ntfy.example.org'],
    ['server', 'http://ntfy.example.org'],
    ['topic', 'with a space'],
    ['topic', '../admin'],
    ['topic', 'x'.repeat(65)],
    ['token', 'two\r\nX-Header: lines'],
    ['token', 'ä'],
    ['username', 'with:colon'],
  ])('is refused when the %s is %j, and repeated nowhere', (field, value) => {
    const fields = { ...typed(), ...(field === 'username' ? { password: 'x' } : {}) };
    const prepared = channelWith().prepare({ ...fields, [field]: value }, 'new');
    expect(prepared).toMatchObject({ ok: false, problems: [{ field }] });
    expect(JSON.stringify(prepared)).not.toContain(value);
  });

  it('is refused when it has half of a name and a password, or a token beside them', () => {
    const channel = channelWith();
    for (const [more, field] of [
      [{ username: 'zoe' }, 'password'],
      [{ password: 'x' }, 'username'],
      [{ username: 'zoe', password: 'x', token: 'y' }, 'token'],
    ] as const) {
      const prepared = channel.prepare(typed(more), 'new');
      expect(prepared).toMatchObject({ ok: false, problems: [{ field }] });
    }
  });
});

describe('[isolation-rule-6] the topic and the token', () => {
  it('go only to the server that they were entered for, whatever the settings say', async () => {
    const other = await startServer({ host: 'ntfy.localhost' });
    const { channel } = channelFor(server, { allowed: [server.address, other.address] });
    const { secret } = targetOf(channel, typed({ token: MARKER }));
    const failure = await failureOf(channel, { settings: { server: other.address }, secret });
    expect(failure?.problem).toBe('settings');
    expect(other.requests).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it.each([400, 401, 403, 404, 429, 500])(
    'are in no failure, also when the server repeats them with %d',
    async (status) => {
      const { channel } = channelFor(server);
      const target = targetOf(channel, typed({ topic: MARKER, token: `${MARKER}-2` }));
      server.refuses(status);
      const failure = await failureOf(channel, target);
      expect(server.requests[0]?.body).toContain(MARKER);
      const isSignIn = status === 401 || status === 403;
      expect(failure?.problem).toBe(isSignIn ? 'sign-in-refused' : 'refused');
      expect(describeError(failure)).toEqual({
        error: 'ChannelError',
        code: `HTTP_${String(status)}`,
      });
      const all = inspect(failure, { depth: Infinity, showHidden: true });
      for (const text of [MARKER, server.address, 'localhost']) expect(all).not.toContain(text);
    },
  );

  it.each(['', 'null', '[]', '{}', MARKER, `{"server":"x","topic":"${MARKER}"`])(
    'are not sent and not repeated when what is stored is damaged (%j)',
    async (stored) => {
      const { channel } = channelFor(server);
      const secret = stored === '' ? undefined : new Secret(stored);
      const failure = await failureOf(channel, { settings: { server: server.address }, secret });
      expect(failure?.problem).toBe('settings');
      expect(inspect(failure, { depth: Infinity, showHidden: true })).not.toContain(MARKER);
      expect(server.requests).toEqual([]);
    },
  );
});

describe('[outbound-urls] where messages go', () => {
  /** With nobody having allowed anything. */
  const unlisted = { allowed: [] };
  const stored = (address: string) => ({
    settings: { server: address },
    secret: new Secret(JSON.stringify({ server: address, topic: MARKER })),
  });

  it.each([
    ['this machine', '127.0.0.1'],
    ['a private network', '192.168.1.20'],
    ['a link', '169.254.1.1'],
    ['the metadata of a cloud machine', '169.254.169.254'],
    ['this machine, in the new form', '::1'],
    ['a private network, in the new form', 'fd12:3456:789a::1'],
    ['a link, in the new form', 'fe80::1'],
    ['an address inside another one', '::ffff:127.0.0.1'],
    ['an address inside a translated one', '64:ff9b::a9fe:a9fe'],
  ])('is not %s, if nobody has allowed it', async (_what, address) => {
    const https = await startServer({ https: true });
    const { channel, names } = channelFor(https, unlisted);
    for (const its of [[address], ['198.17.0.1', address], [address, '198.17.0.1']]) {
      names.set('localhost', its);
      const failure = await failureOf(channel, stored(https.address));
      expect(failure?.problem).toBe('not-reached');
      expect(describeError(failure).code).toBe('ADDRESS_NOT_ALLOWED');
    }
    expect(https.requests).toEqual([]);
  });

  it.each(['127.0.0.1', '[::1]', '127.1', '2130706433', '0x7f.0.0.1', '[::ffff:127.0.0.1]'])(
    'is not %s in the address itself either',
    async (host) => {
      const https = await startServer({ https: true });
      const { channel, names } = channelFor(https, unlisted);
      const prepared = channel.prepare({ server: `https://${host}:${String(https.port)}` }, 'new');
      if (!prepared.ok) throw new Error('Expected it to be a good address');
      const failure = await failureOf(channel, prepared);
      expect(describeError(failure).code).toBe('ADDRESS_NOT_ALLOWED');
      expect(https.requests).toEqual([]);
      expect(names.asked).toEqual([]);
    },
  );

  it('tells a person nothing about which names there are in the network', async () => {
    const https = await startServer({ https: true });
    const { channel, names } = channelFor(https, unlisted);
    const problems: unknown[] = [];
    for (const answer of [['192.168.1.20'], [], new Error(MARKER)]) {
      names.set('localhost', answer);
      problems.push((await failureOf(channel, stored(https.address)))?.problem);
    }
    expect(problems).toEqual(['not-reached', 'not-reached', 'not-reached']);
  });

  it('is a server at home that was allowed, and only that one', async () => {
    const other = await startServer();
    const { channel } = channelFor(server);
    expect(await failureOf(channel, stored(server.address))).toBeUndefined();
    for (const address of [
      // Another port, another name for the same machine, and another scheme.
      other.address,
      `http://ntfy.localhost:${String(server.port)}`,
      `https://localhost:${String(server.port)}`,
    ]) {
      expect(await failureOf(channel, stored(address))).toBeDefined();
    }
    expect(server.messages).toHaveLength(1);
    expect(other.requests).toEqual([]);
  });

  it('is no other server at the same address either, when one was allowed', async () => {
    const [allowed, other] = [
      await startServer({ https: true }),
      await startServer({ https: true }),
    ];
    const { channel } = channelFor(other, { allowed: [allowed.address] });
    for (const host of ['localhost', 'ntfy.localhost', '127.0.0.1']) {
      const address = `https://${host}:${String(other.port)}`;
      const failure = await failureOf(channel, stored(address));
      expect(describeError(failure).code).toBe('ADDRESS_NOT_ALLOWED');
    }
    expect(other.requests).toEqual([]);
  });

  it('is the address that was looked at, also if the name leads elsewhere a moment later', async () => {
    const answers = [['127.0.0.1'], ['127.0.0.2']];
    const addressesOf = (): Promise<readonly string[]> => Promise.resolve(answers.shift() ?? []);
    const { channel } = channelFor(server, { names: { addressesOf } });
    expect(await failureOf(channel, stored(server.address))).toBeUndefined();
    expect(server.messages).toHaveLength(1);
    expect(answers).toEqual([['127.0.0.2']]);
  });

  it('is not what the system thinks of the name', async () => {
    const { channel, names } = channelFor(server);
    // Nobody is there, and the system would lead to the server.
    names.set('localhost', ['127.0.0.2']);
    const failure = await failureOf(channel, stored(server.address));
    expect(failure?.problem).toBe('not-reached');
    expect(describeError(failure).code).toBe('ECONNREFUSED');
    expect(server.requests).toEqual([]);
  });

  it.each([301, 302, 303, 307, 308])('is never where it sends the app with %d', async (status) => {
    const other = await startServer({ host: 'ntfy.localhost' });
    const { channel } = channelFor(server, { allowed: [server.address, other.address] });
    server.answersWith((_request, response) => {
      response.writeHead(status, { location: `${other.address}/?${MARKER}` }).end();
    });
    const failure = await failureOf(channel, stored(server.address));
    expect(failure?.problem).toBe('settings');
    expect(describeError(failure).code).toBe('REDIRECTED');
    expect(other.requests).toEqual([]);
  });

  it('is nowhere without encryption, if nobody has allowed exactly that', async () => {
    const { channel, names } = channelFor(server, {
      allowed: [server.address.replace('http:', 'https:')],
    });
    names.set('localhost', ['198.17.0.1']);
    const failure = await failureOf(channel, stored(server.address));
    expect(failure?.problem).toBe('settings');
    expect(describeError(failure).code).toBe('HTTP_NOT_ALLOWED');
    expect(names.asked).toEqual([]);
  });

  it('is only a server with a valid certificate, also when that was switched off for Node', async () => {
    const https = await startServer({ https: true });
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const { channel } = channelFor(https, { certificates: undefined });
    const failure = await failureOf(channel, stored(https.address));
    expect(failure?.problem).toBe('not-reached');
    expect(describeError(failure).code).toBe('DEPTH_ZERO_SELF_SIGNED_CERT');
    const trusting = channelFor(https).channel;
    expect(await failureOf(trusting, stored(https.address))).toBeUndefined();
    expect(https.messages).toHaveLength(1);
  });
});

describe('[notify-failure] an answer of the server', () => {
  const json = { 'content-type': 'application/json' };
  const send = async (answer: (response: ServerResponse) => void) => {
    const { channel } = channelFor(server);
    server.answersWith((_request, response) => {
      answer(response);
    });
    return failureOf(channel, targetOf(channel, typed()));
  };

  it('that is no answer of ntfy does not count as sent', async () => {
    for (const body of ['<p>Sign in</p>', '{}', 'null', '{"event":"open"}']) {
      const failure = await send((response) => response.writeHead(200, json).end(body));
      expect(failure?.problem).toBe('other');
      expect(describeError(failure).code).toBe('ANSWER_UNUSABLE');
    }
  });

  it('that is too large is not read to its end', async () => {
    const failure = await send((response) => {
      response.writeHead(200, json);
      const more = (): void => {
        while (!response.destroyed && response.write(' '.repeat(LARGEST_ANSWER_BYTES / 4)));
      };
      response.on('drain', more);
      more();
    });
    expect(describeError(failure).code).toBe('ANSWER_TOO_LARGE');
  });

  it('that does not come is waited for until its time is over', async () => {
    const { channel, timers } = channelFor(server);
    server.hangs();
    const isAsked = server.isAsked();
    const failure = failureOf(channel, targetOf(channel, typed()));
    await isAsked;
    await timers.advance(ANSWER_LIMIT_MS);
    expect((await failure)?.problem).toBe('no-answer');
    expect(timers.count).toBe(0);
  });

  it('is not waited for, and nothing goes out, once the app stops', async () => {
    const { channel } = channelFor(server);
    const stop = new StopSwitch();
    stop.pull();
    const failure = await failureOf(channel, targetOf(channel, typed()), stop);
    expect(failure?.problem).toBe('no-answer');
    expect(server.requests).toEqual([]);
  });
});
