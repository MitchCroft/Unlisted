import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, Server, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as Core from '@unlisted/core';
import type * as UpstreamAdapter from '@unlisted/upstream-adapter';
import type { SandboxCheck } from '@unlisted/upstream-adapter';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ServerParts } from './start-server.js';

/** All data is synthetic. */
const SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
const port = await freePort();
/** Has the folders of the people, of which there are none. */
const dataRoot = await mkdtemp(join(tmpdir(), 'unlisted-main-'));
afterAll(() => rm(dataRoot, { recursive: true, force: true }));
const settings = {
  BASE_URL: 'http://localhost:3000',
  DATA_ROOT: dataRoot,
  SECRET_KEY,
  DATABASE_URL: 'sqlite::memory:',
  PORT: String(port),
  LOG_LEVEL: undefined,
};
/** Refused before anything is opened, so the start fails at once. */
const refusedAddress = 'mysql://made-up-password@db.example.org/x';

/** What this system can do, instead of the real check, which starts a process. */
const checkSandbox = vi.hoisted(() => vi.fn<typeof UpstreamAdapter.checkSandbox>());
vi.mock('@unlisted/upstream-adapter', async (importOriginal) => ({
  ...(await importOriginal<typeof UpstreamAdapter>()),
  checkSandbox,
}));
const limited = { outcome: 'limited', files: true, ports: true, udp: true, landlock: 10 } as const;
const EVERY_LIMIT: SandboxCheck = limited;
beforeEach(() => {
  checkSandbox.mockReset().mockResolvedValue(EVERY_LIMIT);
});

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
  /**
   * Without their times, which `run` has checked, and without the entry that the web app is missing: that
   * depends on whether somebody has built it here. `web/web-app.test.ts` tests it.
   */
  readonly lines: readonly unknown[];
}

/** Runs the server's own entry point until it ends. It is asked to stop once it has started. */
async function run(
  env: Readonly<Record<string, string>>,
  started = 'server started',
): Promise<Run> {
  for (const [name, value] of Object.entries({ ...settings, ...env })) vi.stubEnv(name, value);
  const written: string[] = [];
  for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      written.push(parts.join(' '));
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((text) => written.push(String(text).trim()) > 0);
    vi.spyOn(stream, 'on').mockReturnThis();
  }
  // The last entry before the process ends goes straight to the system.
  const { writeSync } = fs;
  vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, data: Uint8Array) => {
    if (fd !== 1 && fd !== 2) return writeSync(fd, data);
    written.push(Buffer.from(data).toString().trim());
    return data.length;
  }) as typeof writeSync);
  // Kept from the test's own process, which must neither end nor keep the handlers.
  const on = vi.spyOn(process, 'on').mockReturnValue(process);
  const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

  vi.resetModules();
  const from = Date.now();
  await import('./main.js');
  let asked = false;
  await vi.waitFor(
    () => {
      if (!asked && written.some((line) => line.includes(started))) {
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
    lines: written.flatMap((line) => {
      const { time, ...rest } = JSON.parse(line) as Record<string, unknown>;
      expect(new Date(String(time)).toISOString()).toBe(time);
      expect(Date.parse(String(time))).toBeGreaterThanOrEqual(from);
      expect(Date.parse(String(time))).toBeLessThanOrEqual(Date.now());
      return rest['problemCode'] === 'WEB-01' ? [] : [rest];
    }),
  };
}

const opening: unknown = {
  level: 'info',
  message: expect.stringContaining('Opening the database') as unknown,
};
const everyLimit: unknown = {
  level: 'info',
  message: expect.stringMatching(/^Jobs run with every limit\. /) as unknown,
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
    expect(lines).toEqual([
      opening,
      everyLimit,
      expect.objectContaining({ problemCode: 'APP-01' }),
    ]);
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
      everyLimit,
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
      everyLimit,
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

describe('[logging] a server that does not stop cleanly', { timeout: 30_000 }, () => {
  const MARKER = 'made-up-marker';

  /** Stands in for a server that starts, and fails to stop with this error. */
  function failToStopWith(make: (core: typeof Core) => Error): void {
    vi.doMock('./start-server.js', () => ({
      startServer: async (_config: unknown, { logger }: ServerParts) => {
        const error = make(await import('@unlisted/core'));
        logger.info('Unlisted server started');
        return { stop: () => Promise.reject(error) };
      },
    }));
    onTestFinished(() => {
      vi.doUnmock('./start-server.js');
    });
  }

  it('says why, in the app’s own words, and ends with an error', async () => {
    failToStopWith(({ ProblemError }) => {
      return new ProblemError('APP-02', 'made-up words', { error: 'RangeError', code: 'EMADEUP' });
    });
    const { exitCode, lines } = await run({});
    expect(exitCode).toBe(1);
    expect(lines.slice(1)).toEqual([
      {
        level: 'error',
        message: 'Unlisted server did not stop cleanly',
        error: 'RangeError',
        code: 'EMADEUP',
        reason: 'made-up words',
        problemCode: 'APP-02',
      },
    ]);
  });

  it('gives only the kind of an error that nobody thought of', async () => {
    failToStopWith(() =>
      Object.assign(new RangeError(MARKER, { cause: new Error(MARKER) }), { reason: MARKER }),
    );
    const { exitCode, output, lines } = await run({});
    expect(exitCode).toBe(1);
    expect(lines.slice(1)).toEqual([
      {
        level: 'error',
        message: 'Unlisted server did not stop cleanly',
        error: 'RangeError',
        problemCode: 'APP-01',
      },
    ]);
    expect(output).not.toContain(MARKER);
  });
});

describe('[deployment-web] the entry point', { timeout: 30_000 }, () => {
  it('reads the web app from where its build puts it, and gives it to the server', async () => {
    const webApp = { made: 'up' };
    const readWebApp = vi.fn(() => Promise.resolve(webApp));
    vi.doMock('./web/read-web-app.js', () => ({ readWebApp }));
    let given: unknown;
    vi.doMock('./start-server.js', () => ({
      startServer: (_config: unknown, parts: ServerParts) => {
        given = parts.webApp;
        parts.logger.info('Unlisted server started');
        return Promise.resolve({ stop: () => Promise.resolve() });
      },
    }));
    onTestFinished(() => {
      vi.doUnmock('./web/read-web-app.js');
      vi.doUnmock('./start-server.js');
    });
    expect((await run({})).exitCode).toBe(0);
    const folder = fileURLToPath(new URL('../../web/dist', import.meta.url));
    expect(readWebApp).toHaveBeenCalledExactlyOnceWith(folder, expect.anything());
    expect(given).toBe(webApp);
  });
});

describe('[no-secrets-in-logs] the most detailed level', { timeout: 30_000 }, () => {
  it('shows no setting when the server starts and stops', async () => {
    const { exitCode, output, lines } = await run({ LOG_LEVEL: 'debug' });
    expect(exitCode).toBe(0);
    expect(lines).toEqual([
      opening,
      everyLimit,
      { level: 'info', message: 'Unlisted server started', port, listensOn: 'every interface' },
      codeLine,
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

/** The one line that shows a secret, on purpose: the code to make the first admin. */
const codeLine = {
  level: 'info',
  message: expect.stringContaining('to make the first one') as unknown,
  setupCode: expect.stringMatching(/^[\w-]{43}$/) as unknown,
};

describe('[first-run] the code for the first admin', { timeout: 30_000 }, () => {
  it('is shown also when only errors are logged, and is another one at each start', async () => {
    const codes = new Set<unknown>();
    for (let start = 0; start < 2; start += 1) {
      // Without the line about the start, `run` waits for this one.
      const { exitCode, lines } = await run({ LOG_LEVEL: 'error' }, 'to make the first one');
      expect(exitCode).toBe(0);
      expect(lines).toEqual([codeLine]);
      codes.add((lines[0] as typeof codeLine).setupCode);
      // Otherwise the next run sees that this one has ended.
      vi.restoreAllMocks();
    }
    expect(codes.size).toBe(2);
  });

  it('is not shown when the operator has chosen one', async () => {
    const code = 'made-up-code-of-the-operator';
    const { output } = await run({ SETUP_TOKEN: code, LOG_LEVEL: 'debug' });
    expect(output).toContain('enter the code from SETUP_TOKEN');
    expect(output).not.toMatch(new RegExp(`${code}|setupCode`));
  });
});

describe('[session-cookie] signing in without encryption', { timeout: 30_000 }, () => {
  it.each(['debug', 'info', 'warn', 'error'])(
    'is said at each start with LOG_LEVEL %s',
    async (level) => {
      const { exitCode, lines } = await run(
        {
          BASE_URL: 'http://unlisted.example.org',
          ALLOW_HTTP_SIGN_IN: 'true',
          LOG_LEVEL: level,
        },
        'to make the first one',
      );
      expect(exitCode).toBe(0);
      const warning = {
        level: 'warn',
        message: expect.stringContaining('People sign in without encryption') as unknown,
        problemCode: 'START-26',
      };
      expect(lines.filter((line) => (line as { level: string }).level === 'warn')).toEqual([
        warning,
      ]);
      if (level === 'error') expect(lines).toEqual([warning, codeLine]);
    },
  );
});

describe('[isolation-rule-5] JOB_ISOLATION', { timeout: 30_000 }, () => {
  const reason = 'Landlock, which limits files, is not part of this kernel';
  const FILTER_ONLY: SandboxCheck = {
    outcome: 'limited',
    files: false,
    ports: false,
    udp: false,
    landlock: 0,
  };

  beforeEach(() => {
    checkSandbox.mockImplementation(({ acceptWeaker }) =>
      Promise.resolve(acceptWeaker ? FILTER_ONLY : { outcome: 'no-support', reason }),
    );
  });

  it('starts nothing weaker unless it is set, and the server starts', async () => {
    const { exitCode, lines } = await run({});
    expect(exitCode).toBe(0);
    expect(lines[1]).toMatchObject({ level: 'error', reason, problemCode: 'JOB-01' });
    expect(checkSandbox.mock.calls).toEqual([
      [{ python: '/usr/bin/python3', acceptWeaker: false }],
    ]);
  });

  it('is passed on to the check when it is `weaker`', async () => {
    const { exitCode, lines } = await run({ JOB_ISOLATION: 'weaker' });
    expect(exitCode).toBe(0);
    expect(lines[1]).toMatchObject({ level: 'warn', reason, problemCode: 'JOB-03' });
  });

  it.each([
    ['', 'START-22'],
    ['Weaker', 'START-22'],
  ])('stops the start before anything is checked or opened when it is %j', async (value, code) => {
    const { exitCode, lines } = await run({ JOB_ISOLATION: value });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([notStarted('JOB_ISOLATION must be exactly', code)]);
    expect(checkSandbox).not.toHaveBeenCalled();
  });

  it('stops the start when it is `weaker` and the key is in a file, without its path', async () => {
    const file = '/made-up-marker/key';
    const { exitCode, output, lines } = await run({
      JOB_ISOLATION: 'weaker',
      SECRET_KEY: '',
      SECRET_KEY_FILE: file,
    });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([notStarted('SECRET_KEY_FILE', 'START-23')]);
    expect(output).not.toContain('made-up-marker');
  });
});
