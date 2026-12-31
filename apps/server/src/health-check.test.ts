import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { isHealthy, whereToAsk } from './health-check.js';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** Answers with this at the one address, and with a page everywhere else, as the app does. */
async function serve(status: number, body: string): Promise<URL> {
  const server = createServer((request, response) => {
    const isAsked = request.method === 'GET' && request.url === '/healthz';
    if (status === 302) response.setHeader('location', '/elsewhere');
    response.writeHead(isAsked ? status : 200).end(isAsked ? body : '{"status":"ok"}');
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return whereToAsk({ PORT: String((server.address() as AddressInfo).port) });
}

const ok = JSON.stringify({ status: 'ok', time: '2026-12-31T00:00:00.000Z' });

describe('[deployment] the health check of the container', () => {
  it('is content with the answer of a healthy app', async () => {
    expect(await isHealthy(await serve(200, ok))).toBe(true);
  });

  it.each([
    ['the page of the app', 200, '<!doctype html><title>Unlisted</title>'],
    ['another word', 200, '{"status":"ill"}'],
    ['nothing at all', 200, 'null'],
    ['an error', 503, ok],
    ['another address', 302, ok],
  ])('is not content with %s', async (_what, status, body) => {
    expect(await isHealthy(await serve(status, body))).toBe(false);
  });

  it('says no when nobody listens', async () => {
    const address = await serve(200, ok);
    for (const server of servers.splice(0)) server.close();
    expect(await isHealthy(address)).toBe(false);
  });

  it('waits no longer than it was told', async () => {
    const server = createServer(() => undefined);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = whereToAsk({ PORT: String((server.address() as AddressInfo).port) });
    expect(await isHealthy(address, 100)).toBe(false);
  });

  it.each([
    [{}, 'http://127.0.0.1:3000/healthz'],
    [{ LISTEN_ADDRESS: '', PORT: ' ' }, 'http://127.0.0.1:3000/healthz'],
    [{ LISTEN_ADDRESS: '0.0.0.0', PORT: '8080' }, 'http://127.0.0.1:8080/healthz'],
    [{ LISTEN_ADDRESS: '172.20.0.5' }, 'http://172.20.0.5:3000/healthz'],
    [{ LISTEN_ADDRESS: '::' }, 'http://[::1]:3000/healthz'],
    [{ LISTEN_ADDRESS: ' 0:0::0 ' }, 'http://[::1]:3000/healthz'],
    [{ LISTEN_ADDRESS: 'fd00:20::5' }, 'http://[fd00:20::5]:3000/healthz'],
  ])('asks where the app listens: %j', (env, address) => {
    expect(whereToAsk(env).href).toBe(address);
  });

  it('has the same usual port and address as the app', () => {
    const { listenAddress, port } = loadConfig({
      BASE_URL: 'http://localhost:3000',
      DATA_ROOT: '/data',
      SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
    });
    const said = whereToAsk({ LISTEN_ADDRESS: listenAddress, PORT: String(port) });
    expect(whereToAsk({}).href).toBe(said.href);
  });
});
