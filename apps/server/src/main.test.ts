import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, Server, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** All data is synthetic. */
const SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
const port = await freePort();
const settings = {
  BASE_URL: 'http://localhost:3000',
  DATA_ROOT: '/made-up-folder',
  SECRET_KEY,
  DATABASE_URL: 'sqlite::memory:',
  PORT: String(port),
  LOG_LEVEL: undefined,
};
/** Refused before anything is opened, so the start fails at once. */
const refusedAddress = 'mysql://made-up-password@db.example.org/x';

/** A port that was free a moment ago. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, '0.0.0.0');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

interface Run {
  readonly exitCode: unknown;
  readonly output: string;
  readonly lines: readonly unknown[];
}

/** Runs the server's own entry point until it ends. It is asked to stop once it has started. */
async function run(env: Readonly<Record<string, string>>): Promise<Run> {
  for (const [name, value] of Object.entries({ ...settings, ...env })) vi.stubEnv(name, value);
  const written: string[] = [];
  for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      written.push(parts.join(' '));
    });
  }
  // Kept from the test's own process, which must neither end nor keep the signal handlers.
  const on = vi.spyOn(process, 'on').mockReturnValue(process);
  const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

  vi.resetModules();
  await import('./main.js');
  let asked = false;
  await vi.waitFor(
    () => {
      if (!asked && written.some((line) => line.includes('server started'))) {
        asked = true;
        const stop = on.mock.calls.find(([signal]) => signal === 'SIGTERM')?.[1];
        // After the entry point has received the running server.
        setImmediate(() => stop?.('SIGTERM', 15));
      }
      expect(exit).toHaveBeenCalled();
    },
    { timeout: 10_000 },
  );
  return {
    exitCode: exit.mock.calls[0]?.[0],
    output: written.join('\n'),
    lines: written.map((line) => JSON.parse(line) as unknown),
  };
}

const opening: unknown = {
  level: 'info',
  message: expect.stringContaining('Opening the database') as unknown,
};
const notStarted = (reason: string, problemCode: string): unknown => ({
  level: 'error',
  message: 'Unlisted server did not start',
  reason: expect.stringContaining(reason) as unknown,
  problemCode,
});

describe('[configuration] LOG_LEVEL decides what the server writes', { timeout: 30_000 }, () => {
  it('writes info lines when it is not set', async () => {
    const { lines } = await run({ DATABASE_URL: refusedAddress });
    expect(lines).toEqual([opening, notStarted('DATABASE_URL must be', 'START-15')]);
  });

  it('drops info lines at warn, but still says why the start failed', async () => {
    const { lines } = await run({ DATABASE_URL: refusedAddress, LOG_LEVEL: 'warn' });
    expect(lines).toEqual([notStarted('DATABASE_URL must be', 'START-15')]);
  });

  it('stops the start with one message when the level is unknown', async () => {
    const { exitCode, lines } = await run({ LOG_LEVEL: 'made-up-level' });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([notStarted('LOG_LEVEL must be debug, info, warn or error', 'START-04')]);
  });
});

describe('[error-codes] a start that failed', { timeout: 30_000 }, () => {
  it('names the code of the problem beside the reason', async () => {
    const { exitCode, lines } = await run({ PORT: '0' });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([notStarted('PORT must be a whole number', 'START-07')]);
  });

  it('names the general code for a problem that nobody thought of', async () => {
    failToListenWith(new Error('another problem'));
    const { exitCode, lines } = await run({});
    expect(exitCode).toBe(1);
    expect(lines).toEqual([opening, expect.objectContaining({ problemCode: 'APP-01' })]);
  });
});

/** What the port gives instead of an answer. The text and the fields stand for an address or a value. */
function failToListenWith(error: Error): void {
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server) {
    process.nextTick(() => this.emit('error', error));
    return this;
  });
}

describe('[logging] a start that failed', { timeout: 30_000 }, () => {
  const MARKER = 'made-up-marker';

  it.each([
    ['of the settings', { PORT: '0' }, 'PORT must be a whole number from 1 to 65535', 'START-07'],
    ['of the database', { DATABASE_URL: refusedAddress }, 'DATABASE_URL must be', 'START-15'],
  ])('gives the app’s own words %s, and nothing else', async (_what, env, reason, code) => {
    const { lines } = await run({ ...env, LOG_LEVEL: 'error' });
    expect(lines).toEqual([notStarted(reason, code)]);
  });

  it('gives the class and the code of an error from the database, without its words', async () => {
    const folder = await mkdtemp(join(tmpdir(), MARKER));
    try {
      const { exitCode, output, lines } = await run({ DATABASE_URL: `sqlite:${folder}` });
      expect(exitCode).toBe(1);
      expect(lines).toEqual([
        opening,
        {
          level: 'error',
          message: 'Unlisted server did not start',
          error: 'Error',
          code: 'EISDIR',
          reason:
            'The database cannot be opened (EISDIR). Check DATABASE_URL, and that the user the ' +
            'server runs as can reach and change the database.',
          problemCode: 'START-09',
        },
      ]);
      expect(output).not.toContain(MARKER);
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it('gives the class and the code of an error from the port, without its words', async () => {
    failToListenWith(
      Object.assign(new Error(`listen EMFILE ${MARKER}`), {
        code: 'EMFILE',
        syscall: 'listen',
        address: MARKER,
      }),
    );
    const { exitCode, output, lines } = await run({});
    expect(exitCode).toBe(1);
    expect(lines).toEqual([
      opening,
      {
        level: 'error',
        message: 'Unlisted server did not start',
        error: 'Error',
        code: 'EMFILE',
        reason: 'The server cannot listen (EMFILE). Check LISTEN_ADDRESS and PORT',
        problemCode: 'START-14',
      },
    ]);
    expect(output).not.toContain(MARKER);
  });

  it.each([
    [
      'with a code',
      Object.assign(new RangeError(MARKER), { code: 'EMADEUP' }),
      { code: 'EMADEUP' },
    ],
    ['without a code', new RangeError(MARKER, { cause: new Error(MARKER) }), {}],
  ])('gives only the kind of an error that nobody thought of, %s', async (_what, thrown, code) => {
    failToListenWith(Object.assign(thrown, { reason: MARKER, name: MARKER }));
    const { exitCode, output, lines } = await run({});
    expect(exitCode).toBe(1);
    expect(lines).toEqual([
      opening,
      {
        level: 'error',
        message: 'Unlisted server did not start',
        error: 'RangeError',
        ...code,
        problemCode: 'APP-01',
      },
    ]);
    expect(output).not.toContain(MARKER);
  });
});

describe('[no-secrets-in-logs] the most detailed level', { timeout: 30_000 }, () => {
  it('shows no setting when the server starts and stops', async () => {
    const { exitCode, output, lines } = await run({ LOG_LEVEL: 'debug' });
    expect(exitCode).toBe(0);
    expect(lines).toEqual([
      opening,
      { level: 'info', message: 'Unlisted server started', port, listensOn: 'every interface' },
      { level: 'info', message: 'Unlisted server stopped' },
    ]);
    for (const value of [SECRET_KEY, settings.DATA_ROOT, settings.DATABASE_URL]) {
      expect(output).not.toContain(value);
    }
  });

  it.each([
    refusedAddress,
    'postgres://made-up:made-up@made-up/made-up@db.example.org/x',
    'postgres://made-up%3Amade-up%40db.example.org/x',
    'postgres://made-up:made-up@db.example.org/x?port=99999',
  ])('shows no part of the database address %s when the start fails', async (address) => {
    const { output } = await run({ DATABASE_URL: address, LOG_LEVEL: 'debug' });
    expect(output).toContain('did not start');
    expect(output).toContain('START-15');
    expect(output).not.toMatch(/made-up|example\.org|99999/);
  });
});
