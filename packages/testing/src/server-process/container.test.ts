import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { entriesIn, freePort, listen } from './server-process.test-helper.js';

/** What the container image starts, as the image starts it: see the Dockerfile. */
const file = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));
const SERVER = file('apps/server/src/main.ts');
const HEALTH_CHECK = file('apps/server/src/health-check.ts');

interface Ended {
  readonly exitCode: unknown;
  readonly output: string;
  readonly problem: string;
}

function run(args: readonly string[], settings: Readonly<Record<string, string>>): Promise<Ended> {
  const env = { PATH: process.env['PATH'], ...settings };
  return new Promise((resolve) => {
    execFile(process.execPath, args, { env, timeout: 40_000 }, (error, output, problem) => {
      resolve({ exitCode: error === null ? 0 : error.code, output, problem });
    });
  });
}

const SLOW = { timeout: 60_000 };

describe('[deployment] the server in its container', SLOW, () => {
  it('does not start when its data would be lost with the container', async () => {
    const { exitCode, output, problem } = await run(['--import', 'tsx', SERVER], {
      BASE_URL: 'http://localhost:3000',
      // The one folder that is a part of the container everywhere.
      DATA_ROOT: '/',
      DATABASE_URL: 'sqlite:/made-up-marker/unlisted.db',
      SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
      UNLISTED_CONTAINER: '1',
    });
    expect({ exitCode, problem }).toEqual({ exitCode: 1, problem: '' });
    expect(entriesIn(output)).toEqual([
      {
        level: 'error',
        message: 'Unlisted server did not start',
        reason: expect.stringMatching(/^The folder in DATA_ROOT is /) as unknown,
        problemCode: 'START-30',
      },
    ]);
    expect(output).not.toContain('made-up-marker');
  });

  it('is asked how it is by Node alone, with yes or no', async () => {
    const node = ['--disable-warning=ExperimentalWarning', HEALTH_CHECK];
    const port = await freePort();
    const settings = { LISTEN_ADDRESS: '127.0.0.1', PORT: String(port) };
    expect(await run(node, settings)).toEqual({
      exitCode: 1,
      output: 'Unlisted does not answer as it should\n',
      problem: '',
    });
    // It never gets an answer here, and has to end all the same.
    const { stop } = await listen(port);
    const from = Date.now();
    expect(await run(node, settings)).toMatchObject({ exitCode: 1 });
    const took = Date.now() - from;
    expect(took).toBeGreaterThan(2_900);
    // Docker gives up after 10 seconds, and then nobody sees what the check says.
    expect(took).toBeLessThan(10_000);
    await stop();
  });
});
