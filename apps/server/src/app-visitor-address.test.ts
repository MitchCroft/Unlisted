import { once } from 'node:events';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect, isIP, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeTimers,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { compose } from './compose.js';
import { loadConfig } from './config.js';
import { nobodySignedIn, type ActorSource } from './http/access/access-gate.js';

/** Every address is private, or from a range that is reserved for documentation. */
const PROXY = '172.20.0.2';
const VISITOR = '203.0.113.9';
const OTHER_VISITOR = '203.0.113.10';
const FORGED = '198.51.100.66';

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** The real app, with one more route that says what the app knows about a request. */
function setup(trustedProxies?: string, actorSource: ActorSource = nobodySignedIn) {
  const logger = new RecordingLogger();
  const config = loadConfig({
    BASE_URL: 'https://unlisted.example.org',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    TRUSTED_PROXIES: trustedProxies,
  });
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
      logger,
      ids: new SequentialIdGenerator(),
      timers: new FakeTimers(),
      jobRepository: new FakeJobRepository(),
      accessRepository: new FakeAccessRepository(),
      actorSource,
    }),
  );
  closing.push(() => app.close());
  app.get('/who', { config: { access: 'public' } }, (request) => ({
    visitorAddress: request.visitorAddress,
    host: request.host,
    hostname: request.hostname,
    protocol: request.protocol,
  }));
  return { app, logger };
}

type Headers = Readonly<Record<string, string>>;

async function who(app: FastifyInstance, remoteAddress: string, headers: Headers = {}) {
  const response = await app.inject({ url: '/who', remoteAddress, headers });
  return response.json<{ readonly visitorAddress?: unknown }>();
}

/** The address that the app takes for the visitor's. */
async function addressOf(app: FastifyInstance, connection: string, forwardedFor?: string) {
  const headers = forwardedFor === undefined ? undefined : { 'x-forwarded-for': forwardedFor };
  return (await who(app, connection, headers)).visitorAddress;
}

describe('[abuse-limits] the address of a visitor', () => {
  it('is that of the connection when there is no proxy', async () => {
    const { app } = setup();
    expect(await addressOf(app, VISITOR)).toBe(VISITOR);
    expect(await addressOf(app, OTHER_VISITOR)).toBe(OTHER_VISITOR);
  });

  it('is different for two visitors behind a trusted proxy', async () => {
    const { app } = setup(PROXY);
    expect(await addressOf(app, PROXY, VISITOR)).toBe(VISITOR);
    expect(await addressOf(app, PROXY, OTHER_VISITOR)).toBe(OTHER_VISITOR);
  });

  it('is that of a trusted proxy when the request is its own, or it names nobody', async () => {
    const { app } = setup(PROXY);
    expect(await addressOf(app, PROXY)).toBe(PROXY);
  });

  it('cannot be forged by somebody who is not a trusted proxy', async () => {
    for (const trusted of [undefined, PROXY, '172.20.0.0/29,fd00:20::/64']) {
      const { app } = setup(trusted);
      for (const forged of [FORGED, PROXY, `${FORGED}, ${PROXY}`, 'rubbish', '']) {
        expect(await addressOf(app, VISITOR, forged)).toBe(VISITOR);
        // The next address after the proxy's range.
        expect(await addressOf(app, '172.20.0.8', forged)).toBe('172.20.0.8');
      }
    }
  });

  it('is unknown, whatever the header says, when the connection is already gone', async () => {
    for (const trusted of [undefined, PROXY]) {
      const { app, logger } = setup(trusted);
      // Stands for no address: the test client would put one of its own there.
      expect(await addressOf(app, 'gone', FORGED)).toBeUndefined();
      // It may have been a trusted proxy, so nothing is said about the setting.
      expect(logger.entries).toEqual([]);
    }
  });

  it('is known before the app looks who is signed in', async () => {
    const seen: unknown[] = [];
    const { app } = setup(PROXY, {
      actorFor: (request) => {
        seen.push((request as FastifyRequest).visitorAddress);
        return Promise.resolve(undefined);
      },
    });
    app.get('/mine', { config: { access: 'signed-in' } }, () => 'mine');
    const headers = { 'x-forwarded-for': VISITOR };
    const response = await app.inject({ url: '/mine', remoteAddress: PROXY, headers });
    expect(response.statusCode).toBe(401);
    expect(seen).toEqual([VISITOR]);
  });

  const SENT_BY_THE_VISITOR = [
    FORGED,
    PROXY,
    '10.0.0.5',
    '127.0.0.1',
    '::1',
    'rubbish',
    '',
    ' ',
    ',',
    `${FORGED},`,
    `${FORGED}, ${PROXY}`,
    `${PROXY}, ${FORGED}`,
    `"${FORGED}`,
    `for=${FORGED}`,
  ];

  it.each(SENT_BY_THE_VISITOR)(
    'cannot be forged with %j in front of the entry that the proxy adds',
    async (sent) => {
      const { app } = setup(`${PROXY},10.0.0.0/24`);
      expect(await addressOf(app, PROXY, `${sent}, ${VISITOR}`)).toBe(VISITOR);
      expect(await addressOf(app, PROXY, `${sent},${VISITOR}`)).toBe(VISITOR);
      // The same with a second proxy between the first one and the app.
      expect(await addressOf(app, PROXY, `${sent}, ${VISITOR}, 10.0.0.5`)).toBe(VISITOR);
    },
  );

  it.each([
    // Several proxies in a row. The first address from the right that is not trusted counts.
    [`${VISITOR}, 10.0.0.5`, VISITOR],
    [`${VISITOR}, 10.0.0.5, 10.0.0.200, ${PROXY}`, VISITOR],
    [`${FORGED}, 192.0.2.77, 10.0.0.5`, '192.0.2.77'],
    [`${VISITOR}\t,\t10.0.0.5`, VISITOR],
    // Everybody is trusted, so the one who asked first is the visitor.
    ['10.0.0.5', '10.0.0.5'],
    ['10.0.0.7, 10.0.0.5', '10.0.0.7'],
    // What is not an address ends the search at the last proxy that is known.
    [`${FORGED}, rubbish`, PROXY],
    [`${FORGED}, rubbish, 10.0.0.5`, '10.0.0.5'],
    [`${FORGED}, `, PROXY],
    [`${FORGED},,`, PROXY],
    [`${FORGED},, 10.0.0.5`, '10.0.0.5'],
    ['', PROXY],
    ['   ', PROXY],
    [',', PROXY],
    ['unknown', PROXY],
    ['unix:', PROXY],
    [`${VISITOR}:51234`, PROXY],
    ['[2001:db8::9]', PROXY],
    ['[2001:db8::9]:51234', PROXY],
    [`"${VISITOR}"`, PROXY],
    [`${VISITOR} ${FORGED}`, PROXY],
    [`${VISITOR}/32`, PROXY],
    // Some libraries take these for addresses.
    ['1', PROXY],
    ['3405803785', PROXY],
    ['0xcb007109', PROXY],
    ['203.113', PROXY],
    ['0313.0.0161.011', PROXY],
    ['203.0.113.009', PROXY],
    ['203.0.113.9.', PROXY],
    ['２03.0.113.9', PROXY],
  ])('of the header %j is %s', async (forwardedFor, expected) => {
    const { app } = setup(`${PROXY},10.0.0.0/24`);
    // The test client sends text outside ASCII as it is, which a real one cannot.
    expect(await addressOf(app, PROXY, forwardedFor)).toBe(expected);
  });

  it('is written in one way only, so that nobody is counted twice', async () => {
    const { app } = setup(PROXY);
    for (const written of [VISITOR, `::ffff:${VISITOR}`, '::FFFF:cb00:7109', `  ${VISITOR} `]) {
      expect(await addressOf(app, PROXY, written)).toBe(VISITOR);
    }
    for (const written of ['2001:db8::9', '2001:DB8:0:0:0:0:0:9', '2001:0db8::0.0.0.9']) {
      expect(await addressOf(app, PROXY, written)).toBe('2001:db8::9');
      expect(await addressOf(app, written)).toBe('2001:db8::9');
    }
    // The part after the percent sign names an interface, and can be any text.
    expect(await addressOf(app, PROXY, 'fe80::9%made-up')).toBe('fe80::9');
    expect(await addressOf(app, 'fe80::9%eth0')).toBe('fe80::9');
  });

  it('is an address, or that of the connection, whatever the header holds', async () => {
    const { app } = setup(`${PROXY},10.0.0.0/24`);
    const parts = [VISITOR, '10.0.0.5', 'rubbish', '', '%', '::', '2001:db8::9%x', ':', '1.2.3'];
    for (const first of parts) {
      for (const second of parts) {
        for (const third of parts) {
          const address = await addressOf(app, PROXY, [first, second, third].join());
          expect(isIP(String(address))).not.toBe(0);
        }
      }
    }
  });
});

describe('[abuse-limits] which connections are trusted', () => {
  const isTrusted = async (trusted: string, connection: string) =>
    (await addressOf(setup(trusted).app, connection, VISITOR)) === VISITOR;

  it.each([
    // A server that listens on "::" sees IPv4 connections like this.
    [PROXY, `::ffff:${PROXY}`],
    ['172.20.0.0/16', `::ffff:${PROXY}`],
    [`::ffff:${PROXY}`, PROXY],
    ['::ffff:172.20.0.0/112', PROXY],
    ['::ffff:172.20.0.0/112', `::ffff:${PROXY}`],
    ['172.20.0.0/16', '172.20.0.0'],
    ['172.20.0.0/16', '172.20.255.255'],
    ['172.16.0.0/12', '172.31.255.255'],
    ['172.20.0.0/29', '172.20.0.7'],
    ['fd00:20::2', 'fd00:20::2'],
    ['fd00:20::2', 'FD00:20:0:0:0:0:0:2'],
    ['fd00:20::/64', 'fd00:20:0:0:ffff:ffff:ffff:ffff'],
    ['fc00::/7', 'fdff::1'],
    ['fe80::/10', 'fe80::1%eth0'],
    [`192.0.2.1, ${PROXY}`, PROXY],
  ])('%s trusts %s', async (trusted, connection) => {
    expect(await isTrusted(trusted, connection)).toBe(true);
  });

  it.each([
    [PROXY, '172.20.0.3'],
    [PROXY, '172.20.0.20'],
    ['172.20.0.0/16', '172.19.255.255'],
    ['172.20.0.0/16', '172.21.0.0'],
    ['172.16.0.0/12', '172.32.0.0'],
    ['172.20.0.0/29', '172.20.0.8'],
    ['172.20.0.0/29', '::ffff:172.20.0.8'],
    // The same bits in the other version of IP.
    [PROXY, '::ac14:2'],
    ['::ac14:2', PROXY],
    ['172.20.0.0/16', 'ac14::1'],
    ['ac14::/16', PROXY],
    ['fd00:20::2', 'fd00:20::3'],
    ['fd00:20::/64', 'fd00:20:0:1::'],
    ['fc00::/7', 'fe00::1'],
  ])('%s does not trust %s', async (trusted, connection) => {
    expect(await isTrusted(trusted, connection)).toBe(false);
  });
});

describe('[reverse-proxy] what a proxy says about the host and the protocol', () => {
  const claims = {
    host: 'unlisted.example.org',
    'x-forwarded-host': 'forged.example.org',
    'x-forwarded-proto': 'https',
    'x-forwarded-port': '8443',
    forwarded: `for=${FORGED};host=forged.example.org;proto=https`,
    'x-real-ip': FORGED,
  };

  it.each([PROXY, VISITOR])('is not believed from %s', async (connection) => {
    const { app } = setup(PROXY);
    expect(await who(app, connection, claims)).toEqual({
      visitorAddress: connection,
      host: 'unlisted.example.org',
      hostname: 'unlisted.example.org',
      protocol: 'http',
    });
  });
});

describe('[logging] [error-codes] a problem with a proxy', () => {
  const NOT_TRUSTED = {
    level: 'warn',
    message: expect.stringMatching(/TRUSTED_PROXIES.*only once/s) as unknown,
    fields: { problemCode: 'PROXY-01' },
  };
  const UNREADABLE = {
    level: 'warn',
    message: expect.stringMatching(/X-Forwarded-For.*only once/s) as unknown,
    fields: { problemCode: 'PROXY-03' },
  };
  const MISSING = {
    level: 'warn',
    message: expect.stringMatching(
      /without .*X-Forwarded-For.*or the visitor did not come through the proxy.*nothing to do.*only once/s,
    ) as unknown,
    fields: { problemCode: 'PROXY-02' },
  };
  const FROM_THE_REQUEST = [PROXY, VISITOR, OTHER_VISITOR, FORGED, 'made-up', 'example.org'];
  const nothingFromTheRequest = (logger: RecordingLogger) => {
    for (const text of FROM_THE_REQUEST) expect(logger.contains(text)).toBe(false);
  };

  it.each([
    ['x-forwarded-for', FORGED],
    ['x-forwarded-host', 'made-up.example.org'],
    ['x-forwarded-proto', 'made-up'],
    ['forwarded', `for=${FORGED}`],
  ])('is logged once when %s comes from an address that is not trusted', async (name, value) => {
    for (const trusted of [undefined, PROXY]) {
      const { app, logger } = setup(trusted);
      await who(app, VISITOR, { [name]: value });
      expect(logger.entries).toEqual([NOT_TRUSTED]);
      await who(app, OTHER_VISITOR, { [name]: value });
      await app.inject({ url: '/not-there', remoteAddress: VISITOR, headers: { [name]: value } });
      expect(logger.entries).toHaveLength(1);
      nothingFromTheRequest(logger);
    }
  });

  it('is logged again after the next start', async () => {
    for (let start = 0; start < 2; start += 1) {
      const { app, logger } = setup();
      await addressOf(app, VISITOR, FORGED);
      expect(logger.entries).toHaveLength(1);
    }
  });

  it.each(['made-up', `${VISITOR}:51234`, `${FORGED}, made-up`, `${VISITOR}, `])(
    'is logged once when a trusted proxy sends %j, which names no address',
    async (forwardedFor) => {
      const { app, logger } = setup(PROXY);
      await addressOf(app, PROXY, forwardedFor);
      await addressOf(app, PROXY, forwardedFor);
      expect(logger.entries).toEqual([UNREADABLE]);
      nothingFromTheRequest(logger);
      // The two problems have different causes, so one does not hide the other.
      await addressOf(app, VISITOR, FORGED);
      expect(logger.entries).toEqual([UNREADABLE, NOT_TRUSTED]);
    },
  );

  it.each([undefined, '', '  '])(
    'is logged once when a trusted proxy names nobody, with the header %j',
    async (forwardedFor) => {
      const { app, logger } = setup(PROXY);
      await addressOf(app, PROXY, forwardedFor);
      await addressOf(app, PROXY, forwardedFor);
      expect(logger.entries).toEqual([MISSING]);
      nothingFromTheRequest(logger);
      // Each problem has a cause of its own, so none hides another.
      await addressOf(app, PROXY, 'made-up');
      await addressOf(app, VISITOR, FORGED);
      expect(logger.entries).toEqual([MISSING, UNREADABLE, NOT_TRUSTED]);
    },
  );

  it('is not logged when a proxy or this machine asks whether the app is healthy', async () => {
    const { app, logger } = setup(`${PROXY},127.0.0.1`);
    for (const remoteAddress of [PROXY, '127.0.0.1']) {
      for (const method of ['GET', 'HEAD'] as const) {
        const response = await app.inject({ method, url: '/healthz?from=proxy', remoteAddress });
        expect(response.statusCode).not.toBe(404);
      }
    }
    expect(logger.entries).toEqual([]);
    // Only the health check itself.
    await app.inject({ url: '/healthz/not-there', remoteAddress: PROXY });
    expect(logger.entries).toEqual([MISSING]);
  });

  it('is not there when all is well', async () => {
    const { app, logger } = setup(PROXY);
    const headers = { 'x-forwarded-host': 'unlisted.example.org', 'x-forwarded-proto': 'https' };
    await who(app, PROXY, { ...headers, 'x-forwarded-for': VISITOR });
    await who(app, PROXY, { ...headers, 'x-forwarded-for': `rubbish, ${VISITOR}` });
    await who(app, VISITOR);
    expect(logger.entries).toEqual([]);
  });
});

/** Sends the text as it is over a connection of its own, and gives the whole answer. */
async function sendRaw(port: number, text: string): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  let answer = '';
  socket.setEncoding('latin1').on('data', (part: string) => {
    answer += part;
  });
  // The app may cut the connection before it has read everything.
  socket.on('error', () => undefined);
  socket.write(text);
  await once(socket, 'close');
  return answer;
}

const listeningPort = (server: Server) => (server.address() as AddressInfo).port;

describe('[abuse-limits] the address of a visitor, over real connections', () => {
  const ask = (...headers: string[]) =>
    ['GET /who HTTP/1.1', 'Host: localhost', 'Connection: close', ...headers, '', ''].join('\r\n');

  it('is found in several headers and in a very long one', async () => {
    const { app } = setup('127.0.0.1');
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = listeningPort(app.server);
    const found = (address: string): unknown =>
      expect.stringContaining(`"visitorAddress":"${address}"`);

    expect(
      await sendRaw(port, ask(`X-Forwarded-For: ${FORGED}`, `x-forwarded-for: ${VISITOR}`)),
    ).toEqual(found(VISITOR));
    expect(await sendRaw(port, ask(`X-Forwarded-For: ${FORGED}`, 'X-Forwarded-For:'))).toEqual(
      found('127.0.0.1'),
    );
    const long = `X-Forwarded-For: ${`${FORGED}, `.repeat(900)}`;
    expect(await sendRaw(port, ask(long + VISITOR))).toEqual(found(VISITOR));
    // Trusted all the way, so the app looks at every entry.
    const trusted = `X-Forwarded-For: ${VISITOR}${', 127.0.0.1'.repeat(1_000)}`;
    expect(await sendRaw(port, ask(trusted))).toEqual(found(VISITOR));
    const tooLong = `X-Forwarded-For: ${`${FORGED}, `.repeat(1_200)}`;
    expect(await sendRaw(port, ask(tooLong + VISITOR))).toMatch(/^HTTP\/1\.1 431 /);
  });

  it('is found after more header lines than Node takes by itself', async () => {
    const { app } = setup('127.0.0.1');
    await app.listen({ port: 0, host: '127.0.0.1' });
    // Some versions of Node leave out what comes after the first 1,000, which here is the line that
    // the proxy added. Then the line that the visitor wrote would count.
    const lines = Array<string>(2_500).fill('a:b');
    const request = ask(`X-Forwarded-For: ${FORGED}`, ...lines, `X-Forwarded-For: ${VISITOR}`);
    expect(await sendRaw(listeningPort(app.server), request)).toContain(
      `"visitorAddress":"${VISITOR}"`,
    );
  });

  // Elsewhere, 127.0.0.1 is the only address that loopback has without setting up others.
  it.skipIf(process.platform !== 'linux')('is right behind one proxy and behind two', async () => {
    const { app, logger } = setup('127.0.0.2,127.0.0.3');
    await app.listen({ port: 0, host: '127.0.0.1' });
    const inner = await startProxy('127.0.0.2', listeningPort(app.server));
    const outer = await startProxy('127.0.0.3', inner);
    for (const port of [inner, outer]) {
      for (const visitor of ['127.0.0.11', '127.0.0.12']) {
        expect(await askFrom(visitor, port)).toMatchObject({ visitorAddress: visitor });
        expect(await askFrom(visitor, port, { 'x-forwarded-for': FORGED })).toMatchObject({
          visitorAddress: visitor,
          host: `127.0.0.1:${String(port)}`,
          protocol: 'http',
        });
      }
    }
    expect(logger.entries).toEqual([]);
    // Past the proxy, straight to the app.
    const forged = { 'x-forwarded-for': FORGED };
    expect(await askFrom('127.0.0.11', listeningPort(app.server), forged)).toMatchObject({
      visitorAddress: '127.0.0.11',
    });
    expect(logger.entries).toHaveLength(1);
  });

  const hasIpv6 = Object.values(networkInterfaces())
    .flat()
    .some((found) => found?.address === '::1');

  it.skipIf(!hasIpv6)('is the same for IPv4 on a server that listens on "::"', async () => {
    const { app } = setup('127.0.0.1');
    await app.listen({ port: 0, host: '::' });
    const port = listeningPort(app.server);
    expect(await sendRaw(port, ask())).toContain('"visitorAddress":"127.0.0.1"');
    expect(await sendRaw(port, ask(`X-Forwarded-For: ${VISITOR}`))).toContain(
      `"visitorAddress":"${VISITOR}"`,
    );
  });
});

/** Passes requests on and adds the address it sees to X-Forwarded-For, as nginx is usually set. */
async function startProxy(ownAddress: string, target: number): Promise<number> {
  const proxy = createServer((incoming, answer) => {
    const before = incoming.headers['x-forwarded-for'];
    const visitor = incoming.socket.remoteAddress ?? '';
    const passedOn = httpRequest({
      host: '127.0.0.1',
      port: target,
      localAddress: ownAddress,
      path: incoming.url,
      agent: false,
      headers: {
        ...incoming.headers,
        'x-forwarded-for': before === undefined ? visitor : `${String(before)}, ${visitor}`,
        'x-forwarded-host': 'forged.example.org',
        'x-forwarded-proto': 'https',
      },
    });
    passedOn.on('response', (response) => response.pipe(answer));
    passedOn.end();
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  closing.unshift(async () => {
    proxy.close();
    await once(proxy, 'close');
  });
  return listeningPort(proxy);
}

/** Asks as somebody with this address. */
async function askFrom(ownAddress: string, port: number, headers: Headers = {}): Promise<unknown> {
  const asked = httpRequest({
    host: '127.0.0.1',
    port,
    localAddress: ownAddress,
    path: '/who',
    agent: false,
    headers,
  });
  asked.end();
  const [response] = (await once(asked, 'response')) as [AsyncIterable<Buffer>];
  const parts: Buffer[] = [];
  for await (const part of response) parts.push(part);
  return JSON.parse(Buffer.concat(parts).toString()) as unknown;
}
