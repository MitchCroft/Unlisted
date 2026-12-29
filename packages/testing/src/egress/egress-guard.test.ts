import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as connectTls } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installEgressGuard, type EgressGuard } from './egress-guard.js';

// If the guard does not work, these names still lead nowhere, and 192.0.2.1 is never a real machine.
const outside = 'outside.invalid';
const outsideIp = '192.0.2.1';
const refused = 'Tests may not connect to other machines';

const failure = async (socket: NodeJS.EventEmitter): Promise<unknown> =>
  ((await once(socket, 'error').catch((error: unknown) => [error])) as unknown[])[0];

describe('[test-egress] connections to other machines', () => {
  let guard: EgressGuard;

  // This guard sits in front of the one that every test file gets, which would fail these tests.
  beforeEach(() => {
    guard = installEgressGuard();
  });

  afterEach(() => {
    guard.uninstall();
  });

  it('refuses fetch, and fails the check even though the error was swallowed', async () => {
    const error: unknown = await fetch(`https://${outside}/x`).catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      cause: { message: expect.stringContaining(refused) as unknown },
    });
    expect(() => {
      guard.check();
    }).toThrow(`${refused}, but something tried: ${outside}:443`);
    expect(() => {
      guard.check();
    }).not.toThrow();
  });

  it.each<[string, () => NodeJS.EventEmitter, string]>([
    ['a port and a host', () => connect(25, outside), `${outside}:25`],
    ['options', () => connect({ host: outside, port: 25 }), `${outside}:25`],
    ['an IP address', () => connect(25, outsideIp), `${outsideIp}:25`],
    ['an IPv6 address', () => connect(25, '2001:db8::1'), '2001:db8::1:25'],
    ['TLS', () => connectTls({ host: outside, port: 993 }), `${outside}:993`],
    [
      'a name that starts like loopback',
      () => connect(25, '127.0.0.1.invalid'),
      '127.0.0.1.invalid:25',
    ],
  ])('refuses a socket given %s', async (_how, open, target) => {
    expect(await failure(open())).toMatchObject({
      code: 'ERR_TEST_EGRESS',
      message: expect.stringContaining(refused) as unknown,
    });
    expect(() => {
      guard.check();
    }).toThrow(target);
  });

  it('refuses a socket that is written to at once', async () => {
    const socket = connect(25, outside);
    socket.write('hello');
    expect(await failure(socket)).toMatchObject({ code: 'ERR_TEST_EGRESS' });
  });

  it('leaves loopback alone, for sockets and for fetch', async () => {
    const server = createHttpServer((_request, response) => response.end('here'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    try {
      for (const host of ['127.0.0.1', 'localhost']) {
        expect(await (await fetch(`http://${host}:${String(port)}/`)).text()).toBe('here');
      }
      const socket = connect(port);
      await once(socket, 'connect');
      socket.destroy();
      // A machine without IPv6 fails these on its own, which is not the guard's doing.
      for (const host of ['::1', '::ffff:127.0.0.1', '127.8.9.10']) {
        const other = connect(port, host);
        await once(other, 'connect').catch(() => undefined);
        other.destroy();
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
    guard.check();
  });

  it.skipIf(process.platform === 'win32')('leaves socket files alone', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'unlisted-egress-'));
    const path = join(directory, 's');
    const server = createServer((socket) => socket.end());
    server.listen(path);
    await once(server, 'listening');
    try {
      for (const socket of [connect(path), connect({ path })]) {
        await once(socket, 'connect');
        socket.destroy();
      }
      guard.check();
    } finally {
      server.close();
      rmSync(directory, { recursive: true });
    }
  });
});

describe('[test-egress] the setup file', () => {
  // The test body passes, so this only "fails", as it must, when the check after it does its work.
  it.fails('fails a test that swallowed the refusal', async () => {
    await fetch(`https://${outside}/`).catch(() => undefined);
  });

  it('fails the file for an attempt after its last test', async () => {
    const atTheEnd: (() => void)[] = [];
    vi.doMock('vitest', () => ({
      afterEach: () => undefined,
      afterAll: (hook: () => void) => atTheEnd.push(hook),
    }));
    vi.resetModules();
    try {
      await import('./setup.js');
      await failure(connect(25, outsideIp));
    } finally {
      vi.doUnmock('vitest');
      expect(atTheEnd).toHaveLength(1);
      expect(atTheEnd[0]).toThrow(refused);
    }
  });
});
