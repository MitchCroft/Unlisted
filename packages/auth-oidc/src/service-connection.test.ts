import type { ServerResponse } from 'node:http';
import { FakeNameLookup, FakeOidcService, sendJson, type ServicePath } from '@unlisted/testing';
import { allOf, refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANSWER_LIMIT_MS,
  LARGEST_ANSWER_BYTES,
  type ConnectionTarget,
} from './service-connection.js';
import { setUp, type Setup } from './sign-in-setup.test-helper.js';

let its: Setup;
const others: FakeOidcService[] = [];
const start = async (...options: Parameters<typeof setUp>): Promise<Setup> => {
  its = await setUp(...options);
  return its;
};
const startAnother = async (host: string): Promise<FakeOidcService> => {
  const other = await FakeOidcService.start({ host });
  others.push(other);
  return other;
};
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const service of [its.service, ...others.splice(0)]) await service.stop();
});

const problemOf = async (work: Promise<unknown>): Promise<string> =>
  (await refusalOf(work)).problem;
const DESCRIPTION = '/.well-known/openid-configuration';
/** Everything that the app asks the service for. */
const ASKED: readonly ServicePath[] = [DESCRIPTION, '/token', '/keys', '/userinfo'];
/** With these, the app has to ask at each of those addresses. */
const askEverywhere = ({ service }: Setup): void => {
  service.person = { sub: 'person-7' };
  service.userInfo = { email: 'ada@example.org' };
};
const UPGRADE = 'Connection: Upgrade\r\nUpgrade: websocket\r\n';
const json = { 'content-type': 'application/json' };

describe.each(ASKED)('[oidc-login] an answer at %s', (path) => {
  const answers = async (answer: (response: ServerResponse) => void): Promise<Setup> => {
    askEverywhere(await start());
    its.service.answersWith(path, (_request, response) => {
      answer(response);
    });
    return its;
  };

  it('that is too large is refused, and not read to its end', async () => {
    let wasCutOff: Promise<unknown> = Promise.resolve();
    await answers((response) => {
      wasCutOff = new Promise((resolve) => response.on('close', resolve));
      response.writeHead(200, json);
      const more = (): void => {
        while (!response.destroyed && response.write(' '.repeat(64 * 1024)));
      };
      response.on('drain', more);
      more();
    });
    expect(await problemOf(its.signIn())).toBe('answer-too-large');
    await wasCutOff;
  });

  it.each<[string, (response: ServerResponse) => void]>([
    ['never comes', () => undefined],
    ['begins and never ends', (response) => response.writeHead(200, json).write('{')],
  ])('that %s is waited for until its time is over', async (_what, answer) => {
    const { service, timers } = await answers(answer);
    const isAsked = service.isAsked(path);
    const problem = problemOf(its.signIn());
    await isAsked;
    await timers.advance(ANSWER_LIMIT_MS);
    expect(await problem).toBe('no-answer');
    expect(timers.count).toBe(0);
  });

  it.each<[string, string, boolean]>([
    // Node then ends the connection, and says neither that there is an answer nor that there is none.
    ['changes to another protocol', `101 Switching Protocols\r\n${UPGRADE}\r\n`, true],
    ['offers another protocol', `200 OK\r\n${UPGRADE}Content-Length: 9\r\n\r\n{`, false],
    ['only says that it will come', '103 Early Hints\r\n\r\n', false],
    ['breaks off in its headers', '200 OK\r\nContent-Type: appl', false],
  ])('that %s ends by the limit, and the next login works', async (_what, text, endsIt) => {
    let wasEnded: Promise<unknown> = Promise.resolve();
    const { service, timers } = await answers(({ socket }) => {
      if (endsIt) wasEnded = new Promise((resolve) => socket?.once('close', resolve));
      socket?.write(`HTTP/1.1 ${text}`);
    });
    const isAsked = service.isAsked(path);
    const problem = problemOf(its.signIn());
    await isAsked;
    // Otherwise the limit could come before the answer, and the test would not see what it is about.
    await wasEnded;
    await timers.advance(ANSWER_LIMIT_MS);
    expect(await problem).toBe('no-answer');
    expect(timers.count).toBe(0);
    service.answersWith(path, undefined);
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
  });

  it.each([301, 302, 303, 307, 308])(
    'that leads elsewhere with %s is not followed',
    async (status) => {
      const other = await startAnother('id.localhost');
      await answers((response) => {
        response.writeHead(status, { location: other.addressOf(path) }).end();
      });
      expect(await problemOf(its.signIn())).toBe('redirected');
      expect(other.asked).toEqual([]);
    },
  );

  it.each<[string, (response: ServerResponse) => void]>([
    [
      'breaks off',
      (response) => response.writeHead(200, json).write('{', () => response.destroy()),
    ],
    ['is an error of the service', (response) => response.writeHead(500, json).end('{}')],
    ['is empty', (response) => response.writeHead(204).end()],
    [
      'is a page',
      (response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<p>'),
    ],
    [
      'is packed',
      (response) => response.writeHead(200, { ...json, 'content-encoding': 'gzip' }).end('x'),
    ],
    ['has a made-up status', (response) => response.writeHead(999, json).end('{}')],
  ])('that %s is refused', async (what, answer) => {
    await answers(answer);
    expect(await problemOf(its.signIn())).toBe(
      what === 'breaks off' ? 'not-reached' : 'answer-unusable',
    );
  });

  it('comes from the address that the name has at that moment, or from nowhere', async () => {
    // A name that leads to another machine a moment later, which waits at the same port.
    askEverywhere(await start({ service: { host: 'id.localhost' } }));
    const { service, names } = its;
    await its.provider.startLogin();
    const moved = path === DESCRIPTION ? its.timers.advance(60 * 60_000) : its.begin();
    const answer = await moved;
    names.set('id.localhost', ['127.0.0.2']);
    const seen = service.asked.length;
    const work =
      answer === undefined ? its.provider.startLogin() : its.provider.completeLogin(answer);
    expect(await problemOf(work)).toBe('address-not-allowed');
    expect(service.asked).toHaveLength(seen);
  });
});

describe('[outbound-urls] where the app connects to for a sign-in', () => {
  it('is asked with the name, the port and each address', async () => {
    const asked: unknown[] = [];
    const mayConnect = (target: ConnectionTarget): boolean => {
      asked.push(target);
      return target.address === '127.0.0.1';
    };
    await start({ parts: { mayConnect } });
    await its.signIn();
    const { port } = its.service;
    expect(asked).toEqual(
      Array.from({ length: 3 }, () => ({ host: 'localhost', port, address: '127.0.0.1' })),
    );
  });

  it.each<[string, ServicePath]>([
    ['token_endpoint', '/token'],
    ['jwks_uri', '/keys'],
    ['userinfo_endpoint', '/userinfo'],
  ])('is not the %s that the service names, if nobody allowed its address', async (field, path) => {
    const other = await startAnother('id.localhost');
    askEverywhere(await start());
    its.names.set('id.localhost', ['127.0.0.9']);
    its.service.metadata = { [field]: other.addressOf(path) };
    expect(await problemOf(its.signIn())).toBe('address-not-allowed');
    expect(other.asked).toEqual([]);
  });

  it('is the next address if nobody answers at the first', async () => {
    await start({ parts: { mayConnect: ({ address }) => address.startsWith('127.') } });
    its.names.set('localhost', ['127.0.0.2', '127.0.0.1']);
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
  });

  it('is the address that was looked at, also if the name leads elsewhere a moment later', async () => {
    const answers = [['127.0.0.1'], ['127.0.0.2']];
    const addressesOf = (): Promise<readonly string[]> => Promise.resolve(answers.shift() ?? []);
    await start({ parts: { names: { addressesOf } } });
    await its.provider.startLogin();
    expect(its.service.asked).toEqual([DESCRIPTION]);
    expect(answers).toEqual([['127.0.0.2']]);
  });

  it('is not what the system thinks of the name', async () => {
    // Nobody is there, and the system would lead to the service.
    await start({ parts: { mayConnect: () => true } });
    its.names.set('localhost', ['127.0.0.2']);
    const refused = await refusalOf(its.provider.startLogin());
    expect(refused).toMatchObject({ problem: 'not-reached', code: 'ECONNREFUSED' });
    expect(its.service.asked).toEqual([]);
  });

  it('needs every address of the name to be allowed', async () => {
    await start();
    its.names.set('localhost', ['127.0.0.1', '127.0.0.2']);
    expect(await problemOf(its.provider.startLogin())).toBe('address-not-allowed');
    expect(its.service.asked).toEqual([]);
  });

  it.each([
    ['this machine', '127.0.0.1'],
    ['a private network', '192.168.1.20'],
    ['the metadata of a cloud machine', '169.254.169.254'],
    ['this machine, in the new form', '::1'],
  ])('is not %s if nobody decided it', async (_what, address) => {
    await start({ parts: { mayConnect: undefined } });
    its.names.set('localhost', [address]);
    expect(await problemOf(its.provider.startLogin())).toBe('address-not-allowed');
    expect(its.service.asked).toEqual([]);
  });

  it.each(['127.0.0.1', '[::1]', '127.1', '2130706433', '0x7f.0.0.1'])(
    'is not %s in the address itself either',
    async (host) => {
      const service = await startAnother(host);
      await start({
        settings: { issuer: service.issuer },
        parts: { mayConnect: undefined },
      });
      expect(await problemOf(its.provider.startLogin())).toBe('address-not-allowed');
      expect(service.asked).toEqual([]);
    },
  );

  it('may be an IP address that is allowed', async () => {
    await start({ service: { host: '127.0.0.1' } });
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
    expect(its.names.asked).toEqual([]);
  });

  it('may be another machine for the keys, if that is allowed too', async () => {
    const other = await startAnother('id.localhost');
    await start();
    its.service.metadata = { jwks_uri: other.addressOf('/keys') };
    expect(await problemOf(its.signIn())).toBe('proof-not-signed');
    expect(other.asked).toEqual(['/keys']);
  });
});

describe('[oidc-login] a service that cannot be reached', () => {
  it.each<[string, readonly string[] | Error | 'silent', string, string | undefined]>([
    ['has a name that nobody knows', [], 'not-reached', 'ENOTFOUND'],
    [
      'has a name that cannot be looked up now',
      Object.assign(new Error('getaddrinfo EAI_AGAIN ada.example.org'), { code: 'EAI_AGAIN' }),
      'not-reached',
      'EAI_AGAIN',
    ],
    ['has a name that takes for ever to look up', 'silent', 'no-answer', undefined],
  ])('%s', async (_what, answer, problem, code) => {
    await start({ parts: { names: new FakeNameLookup().set('localhost', answer) } });
    const refused = refusalOf(its.provider.startLogin());
    await its.timers.advance(ANSWER_LIMIT_MS);
    expect(await refused).toMatchObject({ problem, code });
    expect(allOf(await refused)).not.toContain('ada.example.org');
  });

  it('is not there', async () => {
    await start();
    await its.service.stop();
    const refused = await refusalOf(its.provider.startLogin());
    expect(refused).toMatchObject({ problem: 'not-reached', code: 'ECONNREFUSED' });
  });

  it('sends more headers than the app reads', async () => {
    await start();
    its.service.answersWith(DESCRIPTION, (_request, response) => {
      response.writeHead(200, { ...json, 'x-long': 'x'.repeat(64 * 1024) }).end('{}');
    });
    const refused = await refusalOf(its.provider.startLogin());
    expect(refused).toMatchObject({ problem: 'answer-too-large', code: 'HPE_HEADER_OVERFLOW' });
  });

  it('speaks no HTTP', async () => {
    await start();
    its.service.answersWith(DESCRIPTION, (_request, response) =>
      response.socket?.end('220 Hello\r\n'),
    );
    const refused = await refusalOf(its.provider.startLogin());
    expect(refused.problem).toBe('answer-unusable');
  });
});

describe('[oidc-login] the connection to the service', () => {
  const overHttps = async (host = 'localhost', trusts = true): Promise<Setup> => {
    const service = await FakeOidcService.start({ https: true, host });
    others.push(service);
    const certificates = trusts ? { certificates: service.certificatePem ?? '' } : {};
    await start({
      settings: { issuer: service.issuer, allowHttp: false },
      parts: certificates,
    });
    return { ...its, service };
  };

  it('works with a certificate that is trusted', async () => {
    const { service, provider } = await overHttps();
    const { login, redirectUrl } = await provider.startLogin();
    const answer = { login, returned: service.visit(redirectUrl) };
    expect(await provider.completeLogin(answer)).toMatchObject({ who: { issuer: service.issuer } });
  });

  it.each([undefined, '0'])('does not work with one that nobody trusts (%s)', async (setting) => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', setting);
    const { provider, service } = await overHttps('localhost', false);
    const refused = await refusalOf(provider.startLogin());
    expect(refused).toMatchObject({ problem: 'not-reached', code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    expect(service.asked).toEqual([]);
  });

  it('does not work with one for another name', async () => {
    const { provider, service } = await overHttps('id.localhost');
    const refused = await refusalOf(provider.startLogin());
    expect(refused).toMatchObject({
      problem: 'not-reached',
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    expect(service.asked).toEqual([]);
  });

  it.each([
    ...['token_endpoint', 'jwks_uri', 'userinfo_endpoint', 'authorization_endpoint'],
    'end_session_endpoint',
  ])('is encrypted at the %s too, also if http was allowed', async (field) => {
    const plain = await startAnother('localhost');
    const service = await FakeOidcService.start({ https: true });
    others.push(service);
    service.person = { sub: 'person-7' };
    service.userInfo = { email: 'ada@example.org' };
    service.metadata = { [field]: `${plain.issuer}x` };
    await start({
      settings: { issuer: service.issuer, allowHttp: true },
      parts: { certificates: service.certificatePem ?? '' },
    });
    const { provider } = its;
    const work = provider
      .startLogin()
      .then(({ login, redirectUrl }) =>
        provider.completeLogin({ login, returned: service.visit(redirectUrl) }),
      )
      .then(({ proof }) => provider.signOutAddress(proof));
    expect(await problemOf(work)).toBe('not-encrypted');
    expect(plain.asked).toEqual([]);
  });

  it('asks for an answer that is not packed', async () => {
    await start();
    await its.signIn();
    for (const path of [DESCRIPTION, '/token', '/keys'] as const) {
      expect(its.service.headersAt(path)['accept-encoding']).toBe('identity');
    }
  });

  it('takes an answer of the largest size', async () => {
    const { service } = await start();
    await its.signIn();
    const room = LARGEST_ANSWER_BYTES - Buffer.byteLength(JSON.stringify({ keys: [], x: '' }));
    service.answersWith('/keys', (_request, response) => {
      sendJson(response, 200, { keys: [], x: 'x'.repeat(room) });
    });
    service.metadata = { jwks_uri: `${service.addressOf('/keys')}?largest` };
    await its.timers.advance(60 * 60_000);
    expect(await problemOf(its.signIn())).toBe('proof-not-signed');
  });
});
