import { fork, type ChildProcess, type StdioOptions } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, existsSync, openSync, readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The server as it really runs: its own entry point in a process of its own, which these tests break or
 * stop. They are here and not in `apps/server`, because tests in the apps may not start processes.
 */
const SERVER = fileURLToPath(new URL('../../../../apps/server/src/main.ts', import.meta.url));
const BREAKS = new URL('./breaks.test-helper.ts', import.meta.url);
/** What stands for a secret or a stored value in everything that breaks. */
const MARKER = 'made-up-marker';
/** Always says that the disk is full. Only Linux has it. */
const FULL_DISK = '/dev/full';

const cleanUp: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanUp.splice(0)) undo();
});

async function listen(port = 0): Promise<{ port: number; stop: () => Promise<void> }> {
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
async function freePort(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_000);
    const taken = await listen(port).catch(() => undefined);
    if (taken === undefined) continue;
    await taken.stop();
    return port;
  }
}

type Entry = Readonly<Record<string, unknown>>;

class ServerProcess {
  /** What it has written so far. */
  readonly written = { stdout: '', stderr: '' };

  private constructor(
    readonly child: ChildProcess,
    readonly port: number,
  ) {}

  static async start(
    options: {
      env?: Readonly<Record<string, string>>;
      stdout?: 'pipe' | number;
      /** The standard error goes where the output goes. */
      isOnePipe?: boolean;
    } = {},
  ): Promise<ServerProcess> {
    const port = await freePort();
    const stdio: StdioOptions = ['ignore', options.stdout ?? 'pipe', 'pipe', 'ipc'];
    const execArgv = ['--import', 'tsx', '--import', BREAKS.href];
    const child = fork(SERVER, {
      execArgv,
      // Only a shell can do that. The server then takes its place, in the same process.
      ...(options.isOnePipe === true && {
        execPath: 'sh',
        execArgv: ['-c', 'exec "$0" "$@" 2>&1', process.execPath, ...execArgv],
      }),
      stdio,
      env: {
        PATH: process.env['PATH'],
        BASE_URL: 'http://localhost:3000',
        DATA_ROOT: '/made-up-folder',
        SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
        DATABASE_URL: 'sqlite::memory:',
        LISTEN_ADDRESS: '127.0.0.1',
        PORT: String(port),
        ...options.env,
      },
    });
    cleanUp.push(() => child.kill('SIGKILL'));
    const server = new ServerProcess(child, port);
    for (const name of ['stdout', 'stderr'] as const) {
      child[name]?.on('data', (text: Buffer) => (server.written[name] += text.toString()));
    }
    return server;
  }

  static async started(
    options: Parameters<typeof ServerProcess.start>[0] = {},
  ): Promise<ServerProcess> {
    const server = await ServerProcess.start(options);
    const answered = vi.waitFor(
      async () => {
        expect(await server.health()).toBe(200);
      },
      { timeout: 30_000, interval: 50 },
    );
    const ended = server.ended().then((end) => {
      throw new Error(`It ended with ${JSON.stringify(end)}`);
    });
    try {
      await Promise.race([answered, ended]);
    } catch (error) {
      const wrote = JSON.stringify(server.written);
      throw new Error(`The server did not start. It wrote ${wrote}`, { cause: error });
    }
    return server;
  }

  /** The status that it answers with. */
  async health(headers: Readonly<Record<string, string>> = {}): Promise<number> {
    return (await fetch(`http://127.0.0.1:${String(this.port)}/healthz`, { headers })).status;
  }

  /** Half of a request, so that a stop has to wait for the rest. */
  async keepBusy(): Promise<void> {
    const socket = connect(this.port, '127.0.0.1');
    socket.on('error', () => undefined);
    cleanUp.push(() => socket.destroy());
    await once(socket, 'connect');
    socket.write('POST /healthz HTTP/1.1\r\nHost: localhost\r\nContent-Le');
    // An answer on a second connection shows that the server has this one.
    await this.health();
  }

  async ended(): Promise<{ exitCode: unknown; signal: unknown }> {
    const [exitCode, signal] = (await once(this.child, 'close')) as unknown[];
    return { exitCode, signal };
  }

  /** Has something done in it that does not end it, and gives its answer. */
  async ask(what: string): Promise<unknown> {
    const answer = once(this.child, 'message');
    this.child.send(what);
    return ((await answer) as unknown[])[0];
  }

  /** No longer reads these, and lets the server fill them until nothing more goes in. */
  async leaveUnread(fill: string, names: readonly ('stdout' | 'stderr')[]): Promise<void> {
    const isFull = async (): Promise<void> => {
      expect(await this.ask(fill)).toBe('full');
    };
    for (const name of names) this.child[name]?.pause();
    // This process still takes a part, up to a limit of its own. After that, all of it stays there.
    await vi.waitFor(
      async () => {
        await isFull();
        for (const name of names) {
          const { readableLength = 0, readableHighWaterMark = 1 } = this.child[name] ?? {};
          expect(readableLength).toBeGreaterThanOrEqual(readableHighWaterMark);
        }
      },
      { timeout: 20_000 },
    );
    await isFull();
  }

  /** Stops reading what it writes there, so that its next write fails. */
  async close(name: 'stdout' | 'stderr'): Promise<void> {
    const stream = this.child[name];
    if (stream === null) throw new Error('expected an output to close');
    const closed = once(stream, 'close');
    stream.destroy();
    await closed;
  }

  /** Tells it to stop, and waits until it has ended. */
  async stopped(): Promise<{ exitCode: unknown; signal: unknown }> {
    const ended = this.ended();
    this.child.kill('SIGTERM');
    return ended;
  }

  /** Breaks it, and waits until it has ended. */
  async breakBy(what: string): Promise<{ exitCode: unknown; signal: unknown }> {
    const ended = this.ended();
    this.child.send(what);
    return ended;
  }
}

/**
 * Every line, without its time, which has to be one of just now. The entry that the web app is missing is
 * left out, because it depends on whether somebody has built it here.
 */
function entriesIn(text: string): Entry[] {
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

/** Where in the helper this is, as the log names it. */
function placeOf(code: string): string {
  const lines = readFileSync(fileURLToPath(BREAKS), 'utf8').split('\n');
  const line = lines.findIndex((text) => text.includes(code)) + 1;
  return `packages/testing/src/server-process/breaks.test-helper.ts:${String(line)}`;
}

const MESSAGE = 'Unlisted server crashed, because nothing caught an error';
const crash = (fields: Entry): Entry => ({ level: 'error', message: MESSAGE, ...fields });
/** Of an error that the helper made. */
const broken = crash({
  error: 'RangeError',
  code: 'EMADEUP',
  places: expect.arrayContaining([placeOf('new RangeError(')]) as unknown,
  problemCode: 'APP-01',
});
const opening = expect.objectContaining({
  message: expect.stringContaining('Opening the database') as unknown,
}) as unknown;
/** What it says depends on this machine. */
const jobLimits = expect.objectContaining({
  message: expect.stringMatching(
    /^(Jobs run with|No job can start|The check of the limits for jobs failed)/,
  ) as unknown,
}) as unknown;
const started = expect.objectContaining({ message: 'Unlisted server started' }) as unknown;
/** The database is new each time, so nobody is an admin yet. */
const setupCode = expect.objectContaining({
  setupCode: expect.stringMatching(/^[\w-]{43}$/) as unknown,
}) as unknown;

const stopped = { level: 'info', message: 'Unlisted server stopped' };

const options = { timeout: 60_000 };

describe('[logging] an error that nothing catches', options, () => {
  it.each(['throw', 'reject'])(
    'ends the server with one entry about its kind and place, and nothing else: %s',
    async (what) => {
      const server = await ServerProcess.started();
      expect(await server.breakBy(what)).toEqual({ exitCode: 1, signal: null });
      const { stdout, stderr } = server.written;
      expect(entriesIn(stdout)).toEqual([opening, jobLimits, started, setupCode, broken]);
      expect(stderr).toBe('');
      expect(stdout).not.toContain(MARKER);
      // First the step that made the error, then the one that called it.
      const { places } = entriesIn(stdout)[4] as { places: string[] };
      const caller = what === 'throw' ? '// thrown here' : '// rejected here';
      expect(places.slice(0, 2)).toEqual([placeOf('new RangeError('), placeOf(caller)]);
    },
  );

  it.each([
    ['reject with nothing', { error: 'undefined' }],
    ['reject with a text', { error: 'string' }],
    ['throw what cannot be asked', { error: 'object' }],
  ])('can be anything: %s', async (what, fields) => {
    const server = await ServerProcess.started();
    expect(await server.breakBy(what)).toEqual({ exitCode: 1, signal: null });
    const { stdout, stderr } = server.written;
    expect(entriesIn(stdout).slice(4)).toEqual([crash({ ...fields, problemCode: 'APP-01' })]);
    expect(stdout + stderr).not.toContain(MARKER);
    expect(stderr).toBe('');
  });

  it('keeps the words and the code of an error that is the app’s own', async () => {
    const server = await ServerProcess.started();
    expect(await server.breakBy('throw the app’s own')).toEqual({ exitCode: 1, signal: null });
    expect(entriesIn(server.written.stdout).slice(4)).toEqual([
      crash({
        error: 'Error',
        code: 'EIO',
        reason: 'made-up words of the app',
        places: [placeOf('new ProblemError('), expect.any(String)] as unknown,
        problemCode: 'START-14',
      }),
    ]);
  });

  it('gives one entry also when a second one follows', async () => {
    const server = await ServerProcess.started();
    expect(await server.breakBy('throw twice')).toEqual({ exitCode: 1, signal: null });
    expect(entriesIn(server.written.stdout)).toEqual([
      opening,
      jobLimits,
      started,
      setupCode,
      broken,
    ]);
    expect(server.written.stderr).toBe('');
  });

  it('ends the server also when the entry about it cannot be made', async () => {
    const server = await ServerProcess.started();
    expect(await server.breakBy('throw when nothing can be logged')).toEqual({
      exitCode: 1,
      signal: null,
    });
    expect(entriesIn(server.written.stdout)).toEqual([opening, jobLimits, started, setupCode]);
    expect(server.written.stderr).toBe('');
  });

  it('is logged also while the server is still starting', async () => {
    // Takes the connection, and never says anything.
    const database = await listen();
    const server = await ServerProcess.start({
      env: { DATABASE_URL: `postgres://made-up@127.0.0.1:${String(database.port)}/x` },
    });
    await vi.waitFor(
      () => {
        expect(server.written.stdout).toContain('Opening the database');
      },
      {
        timeout: 30_000,
      },
    );
    expect(await server.breakBy('throw')).toEqual({ exitCode: 1, signal: null });
    expect(entriesIn(server.written.stdout)).toEqual([opening, broken]);
    await database.stop();
  });

  it('is logged also while the server stops, which is then no clean stop', async () => {
    const server = await ServerProcess.started();
    await server.keepBusy();
    server.child.kill('SIGTERM');
    await vi.waitFor(
      async () => {
        await expect(server.health()).rejects.toThrow();
      },
      // Linux can lose a request for a connection that comes at the moment when the server stops
      // listening. It repeats it after one second, and only then is it refused. The limit is below the
      // five seconds after which the server cuts the half request and ends.
      { timeout: 4_000 },
    );
    expect(await server.breakBy('reject')).toEqual({ exitCode: 1, signal: null });
    expect(entriesIn(server.written.stdout)).toEqual([
      opening,
      jobLimits,
      started,
      setupCode,
      broken,
    ]);
  });
});

describe('[logging] a log that cannot be written', options, () => {
  /** For the output of a server whose log is on a full disk. */
  function fullDisk(): number {
    // Only opened to write, so that nothing is made where it is missing.
    const disk = openSync(FULL_DISK, constants.O_WRONLY);
    cleanUp.push(() => {
      closeSync(disk);
    });
    return disk;
  }

  it.skipIf(!existsSync(FULL_DISK))(
    'does not end the server when its disk is full, and goes to the standard error',
    async () => {
      const server = await ServerProcess.started({ stdout: fullDisk() });
      await vi.waitFor(() => {
        expect(entriesIn(server.written.stderr)).toEqual([opening, jobLimits, started, setupCode]);
      });
      expect(await server.breakBy('throw')).toEqual({ exitCode: 1, signal: null });
      expect(entriesIn(server.written.stderr)).toEqual([
        opening,
        jobLimits,
        started,
        setupCode,
        broken,
      ]);
      expect(server.written.stderr).not.toContain(MARKER);
    },
  );

  it.skipIf(!existsSync(FULL_DISK))('goes there also when the server does not start', async () => {
    const server = await ServerProcess.start({
      env: { PORT: 'made-up' },
      stdout: fullDisk(),
    });
    expect(await server.ended()).toEqual({ exitCode: 1, signal: null });
    expect(entriesIn(server.written.stderr)).toEqual([
      expect.objectContaining({ problemCode: 'START-07' }),
    ]);
  });

  it.each([
    ['breaks', 'throw', { exitCode: 1, signal: null }, broken],
    ['stops', undefined, { exitCode: 0, signal: null }, stopped],
  ])(
    'goes to the standard error when the output is closed and the server then %s',
    async (_then, what, end, entry) => {
      const server = await ServerProcess.started();
      await server.close('stdout');
      expect(await (what === undefined ? server.stopped() : server.breakBy(what))).toEqual(end);
      expect(entriesIn(server.written.stderr)).toEqual([entry]);
    },
  );

  it('is lost when both are closed, and the server still ends with an error', async () => {
    const server = await ServerProcess.started();
    await server.close('stdout');
    await server.close('stderr');
    expect(await server.breakBy('throw')).toEqual({ exitCode: 1, signal: null });
  });

  it('still ends with the crash when Node had much more to write', async () => {
    const server = await ServerProcess.started();
    expect(await server.breakBy('write a lot and throw')).toEqual({ exitCode: 1, signal: null });
    // In the standard error if this process was too busy to read for half a second.
    const { stdout, stderr } = server.written;
    const last = (stdout + stderr).trimEnd().split('\n').at(-1) ?? '';
    expect(entriesIn(last)).toEqual([broken]);
  });

  it('does not hold up the end for long when nobody reads it', async () => {
    const server = await ServerProcess.started();
    await server.leaveUnread('fill the output', ['stdout']);
    const from = performance.now();
    const exited = once(server.child, 'exit');
    server.child.send('throw');
    expect(await exited).toEqual([1, null]);
    expect(performance.now() - from).toBeLessThan(10_000);
    await vi.waitFor(() => {
      expect(entriesIn(server.written.stderr)).toEqual([broken]);
    });
  });

  it('does not hold up the end for long when nobody reads the standard error either', async () => {
    const server = await ServerProcess.started();
    await server.leaveUnread('fill both outputs', ['stdout', 'stderr']);
    const from = performance.now();
    const exited = once(server.child, 'exit');
    server.child.send('throw');
    expect(await exited).toEqual([1, null]);
    expect(performance.now() - from).toBeLessThan(10_000);
  });

  it.each([
    [
      'the standard error, and the output is closed',
      async () => {
        const server = await ServerProcess.started();
        await server.close('stdout');
        await server.leaveUnread('fill the standard error', ['stderr']);
        return server;
      },
    ],
    [
      'the one pipe that is both',
      async () => {
        const server = await ServerProcess.started({ isOnePipe: true });
        await server.leaveUnread('fill the output', ['stdout']);
        return server;
      },
    ],
  ])('does not hold up a server that goes on when nobody reads %s', async (_what, start) => {
    const server = await start();
    // Makes the server log a warning, because the header is not from a proxy that it trusts.
    expect(await server.health({ 'X-Forwarded-For': '192.0.2.1' })).toBe(200);
    expect(await server.ask('say whether entries wait')).toBe('they wait');
    expect(await server.health()).toBe(200);
    const exited = once(server.child, 'exit');
    server.child.kill('SIGTERM');
    expect(await exited).toEqual([0, null]);
  });
});

describe('[logging] a server that is told to stop', options, () => {
  it('says so in its last entry, and ends without an error', async () => {
    const server = await ServerProcess.started();
    expect(await server.stopped()).toEqual({ exitCode: 0, signal: null });
    expect(entriesIn(server.written.stdout)).toEqual([
      opening,
      jobLimits,
      started,
      setupCode,
      stopped,
    ]);
    expect(server.written.stderr).toBe('');
  });
});
