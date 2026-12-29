import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/** All data is synthetic. */
const SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
const settings = {
  PATH: process.env['PATH'],
  BASE_URL: 'http://localhost:3000',
  DATA_ROOT: '/made-up-folder',
  SECRET_KEY,
  DATABASE_URL: 'sqlite::memory:',
  PORT: '0',
};
/** Refused before anything is opened, so the start fails at once. */
const refusedAddress = 'mysql://made-up-password@db.example.org/x';

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

interface Run {
  readonly exitCode: unknown;
  readonly output: string;
  readonly lines: readonly unknown[];
}

/** Runs the server's own entry point until it ends. It is asked to stop once it has started. */
async function run(env: NodeJS.ProcessEnv): Promise<Run> {
  const child = fork(fileURLToPath(new URL('./main.ts', import.meta.url)), [], {
    env: { ...settings, ...env },
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  let output = '';
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
    if (output.includes('server started') && !child.killed) child.kill('SIGTERM');
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  const [exitCode] = (await once(child, 'close')) as unknown[];
  const lines = output
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown);
  return { exitCode, output, lines };
}

const opening: unknown = {
  level: 'info',
  message: expect.stringContaining('Opening the database') as unknown,
};
const notStarted = (reason: string): unknown => ({
  level: 'error',
  message: 'Unlisted server did not start',
  reason: expect.stringContaining(reason) as unknown,
});

describe('[configuration] LOG_LEVEL decides what the server writes', { timeout: 30_000 }, () => {
  it('writes info lines when it is not set', async () => {
    const { lines } = await run({ DATABASE_URL: refusedAddress });
    expect(lines).toEqual([opening, notStarted('DATABASE_URL must be')]);
  });

  it('drops info lines at warn, but still says why the start failed', async () => {
    const { lines } = await run({ DATABASE_URL: refusedAddress, LOG_LEVEL: 'warn' });
    expect(lines).toEqual([notStarted('DATABASE_URL must be')]);
  });

  it('stops the start with one message when the level is unknown', async () => {
    const { exitCode, lines } = await run({ LOG_LEVEL: 'made-up-level' });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([notStarted('LOG_LEVEL must be debug, info, warn or error')]);
  });
});

describe('[no-secrets-in-logs] the most detailed level', { timeout: 30_000 }, () => {
  it('shows no setting when the server starts and stops', async () => {
    const { exitCode, output, lines } = await run({ LOG_LEVEL: 'debug' });
    expect(exitCode).toBe(0);
    expect(lines).toEqual([
      opening,
      { level: 'info', message: 'Unlisted server started', port: 0 },
      { level: 'info', message: 'Unlisted server stopped' },
    ]);
    for (const value of [SECRET_KEY, settings.DATA_ROOT, settings.DATABASE_URL]) {
      expect(output).not.toContain(value);
    }
  });

  it('shows no part of the database address when the start fails', async () => {
    const { output } = await run({ DATABASE_URL: refusedAddress, LOG_LEVEL: 'debug' });
    expect(output).toContain('did not start');
    expect(output).not.toMatch(/made-up|example\.org/);
  });
});
