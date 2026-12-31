import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { sandboxedCommand } from './command.js';
import { onAFreePort } from './free-port.test-helper.js';
import { runToEnd, type Ended } from './run-to-end.js';
import { sandboxOnThisMachine } from './sandbox-for-tests.test-helper.js';

const machine = await sandboxOnThisMachine();

/** The address that the app has checked, and the one that the name really has on this machine. */
const CHECKED = '127.0.0.2';
const REAL = '127.0.0.1';

/** Counts who connects. It says what both kinds of mail servers can begin with, and hangs up. */
async function listen(address: string, port = 0): Promise<{ port: number; visits: () => number }> {
  let visits = 0;
  const server = createServer((socket) => {
    visits += 1;
    socket.on('error', () => undefined);
    socket.end('220 made-up\r\n');
  });
  onTestFinished(() => {
    server.close();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, resolve);
  });
  return { port: (server.address() as AddressInfo).port, visits: () => visits };
}

/** At the same port of both addresses. */
const listenAtBoth = (): Promise<Record<'checked' | 'real', Awaited<ReturnType<typeof listen>>>> =>
  onAFreePort(async () => {
    const checked = await listen(CHECKED);
    return { checked, real: await listen(REAL, checked.port) };
  });

/** Runs a script through the launcher, as a job in a folder of its own. */
function run(
  script: string,
  ports: readonly number[],
  environment: Readonly<Record<string, string>>,
): Promise<Ended> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-held-names-')));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const [home, readable] = [join(root, 'own'), join(root, 'readable')];
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(readable);
  const name = join(readable, 'script.py');
  writeFileSync(name, script);
  const command = sandboxedCommand({
    python: machine?.python ?? '',
    run: { kind: 'script', name, arguments: [] },
    readable: [readable],
    ports,
    acceptWeaker: machine?.landlock === 0,
  });
  return runToEnd(command, {
    folder: home,
    environment: { FDB_HOME: home, ...environment },
    timeoutMs: 30_000,
  });
}

/** Tries one line of Python, and prints how it ended. `name`, `port` and `other` are there for it. */
const attempt = (line: string): string => `
import http.client, imaplib, json, os, smtplib, socket, sys, urllib.request
name, port, other = os.environ['FDB_SMTP_HOST'], int(os.environ['FDB_SMTP_PORT']), ${JSON.stringify(REAL)}
try:
    ${line}
    print('done')
except Exception as error:
    print(type(error).__name__, getattr(error, 'errno', None))
`;

describe.skipIf(machine === undefined)(
  '[outbound-urls] a job goes only to the address of a mail server that the app has checked',
  { timeout: 30_000 },
  () => {
    const serverAt = (port: number, host = 'localhost') => ({
      FDB_SMTP_HOST: host,
      FDB_SMTP_PORT: String(port),
      UNLISTED_MAIL_ADDRESSES: JSON.stringify({ sending: [CHECKED] }),
    });

    it.each([
      ['as every module of Python does', 'socket.create_connection((name, port)).close()'],
      ['to send mail', 'smtplib.SMTP(name, port)'],
      ['to read mail', 'imaplib.IMAP4(name, port)'],
      ['for a website', "http.client.HTTPConnection(name, port).request('GET', '/')"],
      ['in capitals', 'socket.create_connection((name.upper(), port)).close()'],
      [
        'after looking it up itself',
        'socket.create_connection(socket.getaddrinfo(name, port)[0][4]).close()',
      ],
    ])('when it connects by the name %s', async (_, line) => {
      const { checked, real } = await listenAtBoth();
      await run(attempt(line), [checked.port], serverAt(checked.port));
      expect({ checked: checked.visits(), real: real.visits() }).toEqual({ checked: 1, real: 0 });
    });

    it.each([
      ['the name itself', 'socket.socket().connect((name, port))'],
      ['the name itself, without an error', 'socket.socket().connect_ex((name, port))'],
      ['the name as bytes', 'socket.socket().connect((name.encode(), port))'],
      ['the address that the name has', 'socket.create_connection((other, port))'],
      ['another name for that address', "socket.create_connection(('ip6-localhost', port))"],
      ['the address in the form of IPv6', "socket.create_connection(('::ffff:127.0.0.1', port))"],
      ['a website at that port', "urllib.request.urlopen(f'http://{other}:{port}/')"],
    ])('and is refused when it connects to %s', async (_, line) => {
      const { checked, real } = await listenAtBoth();
      const { output } = await run(attempt(line), [checked.port], serverAt(checked.port));
      expect(output).not.toBe('done\n');
      expect({ checked: checked.visits(), real: real.visits() }).toEqual({ checked: 0, real: 0 });
    });

    it('and to no other port of it', async () => {
      const checked = await listen(CHECKED);
      const other = await listen(CHECKED);
      const line = `socket.create_connection((name, ${String(other.port)}))`;
      const { output } = await run(
        attempt(line),
        [checked.port, other.port],
        serverAt(checked.port),
      );
      expect(output).toBe('OSError 113\n');
      expect(other.visits()).toBe(0);
    });

    it('and to none at all when the app has checked nothing', async () => {
      const real = await listen(REAL);
      for (const line of [
        'socket.create_connection((name, port))',
        'socket.create_connection((other, port))',
      ]) {
        const environment = { ...serverAt(real.port), UNLISTED_MAIL_ADDRESSES: '{}' };
        expect((await run(attempt(line), [real.port], environment)).output).not.toBe('done\n');
      }
      expect(real.visits()).toBe(0);
    });

    it('for sending and for reading, each at its own port', async () => {
      // The second is the address that was checked for reading, at the port for sending.
      const { checked: sending, real: wrong } = await listenAtBoth();
      const reading = await listen(REAL);
      const outputs: string[] = [];
      for (const line of [
        'socket.create_connection((name, port)).close()',
        "socket.create_connection((name, int(os.environ['FDB_IMAP_PORT']))).close()",
        'socket.create_connection((other, port)).close()',
      ]) {
        const { output } = await run(attempt(line), [sending.port, reading.port], {
          ...serverAt(sending.port),
          FDB_IMAP_HOST: '[LOCALHOST]',
          FDB_IMAP_PORT: String(reading.port),
          UNLISTED_MAIL_ADDRESSES: JSON.stringify({ sending: [CHECKED], reading: [REAL] }),
        });
        outputs.push(output);
      }
      expect(outputs).toEqual(['done\n', 'done\n', 'OSError 113\n']);
      expect([sending, reading, wrong].map(({ visits }) => visits())).toEqual([1, 1, 0]);
    });

    it('and can still go to a website, and look up its name', async () => {
      const script = `${attempt('socket.create_connection((other, 443), timeout=5)')}
print(socket.getaddrinfo('localhost', 443, type=socket.SOCK_STREAM)[0][4][1])`;
      const { output } = await run(script, [587, 443], serverAt(587, 'mail.example.org'));
      // Nothing listens there, and it is the system that says so.
      expect(output).toBe('ConnectionRefusedError 111\n443\n');
    });

    it('and is told nothing about the addresses', async () => {
      const script = "import os; print([name for name in os.environ if 'UNLISTED' in name])";
      expect((await run(script, [587], serverAt(587))).output).toBe('[]\n');
    });

    it.each([
      '',
      'null',
      '[]',
      '{"sending": "127.0.0.2"}',
      '{"sending": ["localhost"]}',
      '{"other": []}',
    ])('and does not start when the addresses are %j', async (addresses) => {
      const environment = { ...serverAt(587), UNLISTED_MAIL_ADDRESSES: addresses };
      expect(await run("print('ran')", [587], environment)).toMatchObject({
        code: 101,
        output: '',
        problem: 'sandbox: the checked addresses of the mail servers are not valid\n',
      });
    });
  },
);

describe.skipIf(machine === undefined)('[isolation-rule-5] a job without a mail server', () => {
  it('connects as before', async () => {
    const real = await listen(REAL);
    const line = `socket.create_connection(('localhost', ${String(real.port)})).close()`;
    const { code } = await run(`import socket; ${line}`, [real.port], {});
    expect({ code, visits: real.visits() }).toEqual({ code: 0, visits: 1 });
  });
});
