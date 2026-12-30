import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PROBE = fileURLToPath(new URL('./probe.py', import.meta.url));
const PATH = '/usr/local/bin:/usr/bin:/bin';
const hasPython = spawnSync('python3', ['--version'], { env: { PATH } }).status === 0;

/**
 * A stand-in for the upstream package, so that this runs where upstream is not installed. It
 * has one place, writes no letter, and runs `attempts` when asked for the broker list, which is when
 * the real package calls its registry. The names it tries can never belong to a real host.
 */
function writeStandIn(directory: string, attempts: string): void {
  const files = {
    '__init__.py': "VERSION = '0'\n",
    'clock.py': 'def now():\n    return 0\n',
    'errors.py': 'class Oops(Exception):\n    pass\n',
    'storage.py': "def load():\n    return {'brokers': {}}\n",
    'telecom.py': "PREFIX = 'tel-'\n",
    'kinds.py': '',
    'tracker.py': '',
    'regions.py': 'PLACES = {}\n',
    'coverage.py': [
      'from . import errors',
      'STATES = {}',
      "def markets():\n    return {'countries': {'TL': 'Testland'}}",
      "def country_names():\n    return {'testland': 'TL', 'tl': 'TL', 'testia': 'TL'}",
      'def plain(text):\n    return text.lower()',
      "def resolve(place, country, region):\n    return 'TL'",
      '',
    ].join('\n'),
    'laws.py': [
      "PLACES = {'testland': ('Testland', 'policy')}",
      'US_PLACES = ()',
      "LAW_NAME = {'policy': 'Deletion request'}",
      "DEADLINE_DAYS = {'policy': 30}",
      "REGULATOR = {'policy': ('', 'None known.')}",
      'def applicable(law):\n    return law\n',
    ].join('\n'),
    'mcp_server.py': [
      'import socket, urllib.request',
      'def attempt(call, *args):',
      '    try:',
      '        call(*args)',
      '    except OSError:',
      '        pass',
      'def run_tool(name, args):',
      "    if name == 'fdb_import_brokers':",
      ...attempts.split('\n').map((line) => `        ${line}`),
      "    return {'letters': []}",
      '',
    ].join('\n'),
  };
  const packageDirectory = join(directory, 'fuck_data_brokers');
  mkdirSync(packageDirectory);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(packageDirectory, name), text);
  }
}

// Without the sandbox, which would refuse all of this by itself.
describe.skipIf(!hasPython)('[jurisdictions] probe.py network guard (needs python3)', () => {
  let directory: string;
  let proxy: Server;
  let proxied: string[];

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'unlisted-stand-in-'));
    proxied = [];
    proxy = createServer((request, response) => {
      proxied.push(request.url ?? '');
      response.writeHead(403).end();
    });
    proxy.on('connect', (request, socket) => {
      proxied.push(request.url ?? '');
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    rmSync(directory, { recursive: true });
    await new Promise((resolve) => proxy.close(resolve));
  });

  async function blockedHosts(env: Record<string, string>): Promise<unknown> {
    const { stdout } = await promisify(execFile)(
      'python3',
      ['-I', '-B', PROBE, directory, '2026-12-28'],
      { env: { PATH, ...env } },
    );
    return (JSON.parse(stdout) as { blockedHosts: unknown }).blockedHosts;
  }

  it.each(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'])(
    'refuses and records a request that %s would send through a proxy on this machine',
    async (variable) => {
      writeStandIn(
        directory,
        [
          "attempt(urllib.request.urlopen, 'https://secure.invalid/')",
          "attempt(urllib.request.urlopen, 'http://plain.invalid/')",
          "attempt(urllib.request.urlopen, 'all://other.invalid/')",
        ].join('\n'),
      );
      const address = proxy.address();
      if (address === null || typeof address === 'string') throw new Error('No proxy port');

      const blocked = await blockedHosts({
        [variable]: `http://127.0.0.1:${String(address.port)}`,
      });

      expect(proxied).toEqual([]);
      expect(blocked).toEqual(['plain.invalid', 'secure.invalid']);
    },
  );

  it.each([
    ['connect', "socket.socket().connect(('connect.invalid', 9))", 'connect.invalid'],
    ['sendto', "udp.sendto(b'x', ('sendto.invalid', 9))", 'sendto.invalid'],
    ['sendmsg', "udp.sendmsg([b'x'], [], 0, ('sendmsg.invalid', 9))", 'sendmsg.invalid'],
    ['getaddrinfo', "socket.getaddrinfo('info.invalid', 9)", 'info.invalid'],
    ['gethostbyname', "socket.gethostbyname('name.invalid')", 'name.invalid'],
    ['gethostbyname_ex', "socket.gethostbyname_ex('name-ex.invalid')", 'name-ex.invalid'],
    ['gethostbyaddr', "socket.gethostbyaddr('192.0.2.1')", '192.0.2.1'],
    ['getnameinfo', "socket.getnameinfo(('192.0.2.2', 9), 0)", '192.0.2.2'],
  ])('refuses and records %s', async (_name, call, host) => {
    writeStandIn(
      directory,
      `udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)\nattempt(lambda: ${call})`,
    );
    expect(await blockedHosts({})).toEqual([host]);
  });
});
