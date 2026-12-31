import { createServer, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { sandboxedCommand } from './command.js';
import { sandboxOnThisMachine } from './sandbox-for-tests.test-helper.js';
import { runToEnd, Workplace, type Ended } from './sandbox-runs.test-helper.js';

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
    let place: Workplace;
    beforeEach(() => {
      place = new Workplace();
    });
    afterEach(() => {
      place.remove();
    });

    const run = (
      script: string,
      ports: readonly number[],
      environment: Readonly<Record<string, string>>,
    ): Promise<Ended> =>
      runToEnd(
        sandboxedCommand({
          python: machine?.python ?? '',
          run: { kind: 'script', name: place.script(script), arguments: [] },
          readable: [place.readable],
          ports,
          acceptWeaker: machine?.landlock === 0,
        }),
        { FDB_HOME: place.own, ...environment },
      );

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
      const checked = await listen(CHECKED);
      const real = await listen(REAL, checked.port);
      await run(attempt(line), [checked.port], serverAt(checked.port));
      expect({ checked: checked.visits(), real: real.visits() }).toEqual({ checked: 1, real: 0 });
    });
  },
);
