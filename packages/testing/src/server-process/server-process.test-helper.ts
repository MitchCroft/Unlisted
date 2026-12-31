import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect } from 'vitest';

/** What the tests of the server as a process share. Only the tests themselves may start one. */

/** Is undone after each test, the last one first. */
export const cleanUp: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanUp.splice(0).reverse()) undo();
});

export async function listen(port = 0): Promise<{ port: number; stop: () => Promise<void> }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket)).listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, 'close');
    },
  };
}

/**
 * One that nobody else takes before the server does, which needs seconds to start. Other tests let the
 * system choose their ports, and it chooses from 32,768 up.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_000);
    const taken = await listen(port).catch(() => undefined);
    if (taken === undefined) continue;
    await taken.stop();
    return port;
  }
}

/** An empty folder that is gone after the test. */
export function emptyFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'unlisted-server-process-'));
  cleanUp.push(() => {
    // A server that was only just stopped can still be writing.
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  return folder;
}

export type Entry = Readonly<Record<string, unknown>>;

/**
 * Every line, without its time, which has to be one of just now. The entry that the web app is missing is
 * left out, because it depends on whether somebody has built it here.
 */
export function entriesIn(text: string): Entry[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line) => {
      const { time, ...rest } = JSON.parse(line) as Entry;
      expect(time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(Math.abs(Date.now() - Date.parse(String(time)))).toBeLessThan(120_000);
      return rest['problemCode'] === 'WEB-01' ? [] : [rest];
    });
}
