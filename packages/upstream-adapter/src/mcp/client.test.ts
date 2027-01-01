import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpstreamError, type StopSignal } from '@unlisted/core';
import { NEVER_STOPS, RecordingLogger } from '@unlisted/testing';
import type { JobEnvironmentInput } from '../job-environment.js';
import { anyCommand } from '../sandbox/any-command.test-helper.js';
import type { SandboxCommand, SandboxedUpstream } from '../sandbox/index.js';
import { refuseSignals } from '../sandbox/sandbox-runs.test-helper.js';
import {
  STOP_GRACE_MS,
  UpstreamMcpClient,
  upstreamMcpCommand,
  type McpSession,
  type UpstreamMcpClientOptions,
} from './client.js';
import { UpstreamMcpError } from './errors.js';
import { scriptedServer } from './scripted-server.test-helper.js';

const PASSWORD = 'synthetic-mailbox-password';

/** What these tests do not start, because upstream may not be installed. */
const UPSTREAM: SandboxedUpstream = {
  python: '/usr/bin/python3',
  packageFolder: '/opt/upstream',
  ownPorts: [5432],
  acceptWeaker: false,
};

let job: JobEnvironmentInput;
let logger: RecordingLogger;

beforeEach(() => {
  logger = new RecordingLogger();
  job = {
    home: realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-mcp-home-'))),
    mail: { FDB_SMTP_PASS: PASSWORD },
    inherited: { LANG: 'C.UTF-8' },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(job.home, { recursive: true });
});

/** The client under test. It is told to stop only by a test that gives a signal. */
function client(
  options: Partial<UpstreamMcpClientOptions> = {},
  command: SandboxCommand = scriptedServer(),
) {
  const real = new UpstreamMcpClient({
    command: () => command,
    logger,
    stopGraceMs: 200,
    ...options,
  });
  return {
    withSession: <T>(
      input: JobEnvironmentInput,
      work: (session: McpSession) => Promise<T>,
      stop: StopSignal = NEVER_STOPS,
    ): Promise<T> => real.withSession(input, work, stop),
  };
}

async function failureOf(work: Promise<unknown>): Promise<UpstreamMcpError> {
  const error: unknown = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof UpstreamMcpError)) {
    throw new Error('Expected an UpstreamMcpError', { cause: error });
  }
  return error;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function pidOf(session: McpSession): Promise<number> {
  const result = await session.callTool('look');
  return (result as unknown as { value: { pid: number } }).value.pid;
}

describe('[mcp-client] calling upstream tools', () => {
  it('starts upstream through the launcher, with what this job may use', () => {
    const { program, args } = upstreamMcpCommand(UPSTREAM)({
      FDB_HOME: job.home,
      FDB_SMTP_PORT: '587',
    });
    expect(program).toBe('/usr/bin/python3');
    expect(args.slice(0, -1)).toEqual([
      '-I',
      '-S',
      '-B',
      expect.stringMatching(/\/launcher\.py$/) as string,
    ]);
    expect(JSON.parse(args.at(-1) ?? '')).toMatchObject({
      run: { kind: 'module', name: 'fuck_data_brokers', arguments: ['mcp'] },
      readable: ['/opt/upstream'],
      ports: [587, 443, 53],
    });
  });

  it('asks for the command of each job, because each may use something else', async () => {
    const environments: unknown[] = [];
    const command = (environment: unknown): SandboxCommand => {
      environments.push(environment);
      return scriptedServer();
    };
    await client({ command }).withSession(job, (session) => session.listTools());
    expect(environments).toEqual([
      { FDB_HOME: job.home, FDB_SMTP_PASS: PASSWORD, FDB_SORT: 'off', LANG: 'C.UTF-8' },
    ]);
  });

  it('starts nothing when a job may not have what it asks for, and logs that with its code', async () => {
    const refused = client({ command: upstreamMcpCommand(UPSTREAM) }).withSession(
      { ...job, mail: { FDB_SMTP_HOST: 'localhost', FDB_SMTP_PORT: '5432' } },
      (session) => session.listTools(),
    );
    await expect(refused).rejects.toMatchObject({ problem: 'refused', problemCode: 'MAILBOX-01' });
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'Upstream job failed',
        fields: {
          failure: 'refused',
          reason: 'Not done: the port for sending mail is one that Unlisted or its database uses',
          problemCode: 'MAILBOX-01',
        },
      },
    ]);
  });

  it('lists the tools with the arguments they need', async () => {
    const tools = await client().withSession(job, (session) => session.listTools());
    expect(tools).toContainEqual({ name: 'look', required: [] });
    expect(tools).toContainEqual({ name: 'refuse', required: ['name'] });
  });

  it('returns what a tool answered, for several calls in one session', async () => {
    const values = await client().withSession(job, async (session) => [
      await session.callTool('look', { limit: '2' }),
      await session.callTool('look', { limit: '3' }),
    ]);
    expect(values).toMatchObject([
      { ok: true, value: { args: { limit: '2' } } },
      { ok: true, value: { args: { limit: '3' } } },
    ]);
  });

  it('returns a refusal with its reason, and the session goes on', async () => {
    await client().withSession(job, async (session) => {
      expect(await session.callTool('refuse', { name: 'Alex' })).toEqual({
        ok: false,
        reason: 'Refused for Alex',
      });
      expect((await session.callTool('look')).ok).toBe(true);
    });
  });

  it('sends plain ASCII, so a name survives whatever character set Python reads with', async () => {
    const result = await client().withSession(job, (session) =>
      session.callTool('look', { name: 'Zoë 😀 李' }),
    );
    expect(result).toMatchObject({
      value: {
        args: { name: 'Zoë 😀 李' },
        line: expect.stringMatching(/^[ -~]+$/) as string,
      },
    });
  });

  it('puts an answer back together when it arrives in pieces', async () => {
    const result = await client().withSession(job, (session) => session.callTool('pieces'));
    expect(result).toEqual({ ok: true, value: 'Zoë' });
  });

  it('refuses a second call while one is under way', async () => {
    await client().withSession(job, async (session) => {
      const first = session.callTool('slow');
      await expect(session.callTool('look')).rejects.toThrow('one call at a time');
      expect(await first).toEqual({ ok: true, value: 'late' });
    });
  });
});

describe('[isolation-rule-5] the environment of the MCP server', () => {
  it("holds only the job's own variables", async () => {
    const result = await client().withSession(job, (session) => session.callTool('look'));
    expect(result).toMatchObject({ ok: true });
    expect((result as unknown as { value: { env: unknown } }).value.env).toEqual({
      FDB_HOME: job.home,
      FDB_SMTP_PASS: PASSWORD,
      FDB_SORT: 'off',
      LANG: 'C.UTF-8',
    });
  });

  it("starts in the person's folder", async () => {
    const result = await client().withSession(job, (session) => session.callTool('look'));
    expect(result).toMatchObject({ ok: true, value: { cwd: job.home } });
  });

  it.each([
    ['missing', 'ENOENT'],
    ['a file', 'ENOTDIR'],
  ])(
    "says that the person's folder is the problem and what the system says, without its path (%s)",
    async (kind, code) => {
      const home = join(job.home, 'not-a-folder');
      if (kind === 'a file') writeFileSync(home, '');
      const error = await failureOf(
        client().withSession({ ...job, home }, (session) => session.listTools()),
      );
      expect(error.failure).toBe('folder');
      expect(error.message).toBe(
        `Upstream was not started: the person's folder is missing or cannot be opened (${code})`,
      );
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: 'Upstream job failed',
          fields: { failure: 'folder', reason: error.message },
        },
      ]);
      expect(`${error.message} ${JSON.stringify(logger.entries)}`).not.toContain(job.home);
    },
  );

  // Upstream starts in the person's folder, where a relative path or an unusual PATH would look.
  it.each(['python3', 'venv/bin/python', './python3', ''])(
    'refuses a path to Python that is not absolute (%j)',
    (python) => {
      expect(() => upstreamMcpCommand({ ...UPSTREAM, python })({})).toThrow(/absolute path/);
    },
  );

  // Root can enter every folder, so this proves nothing there. CI does not run as root.
  it.skipIf(process.getuid?.() === 0)(
    "says that the person's folder is the problem when it cannot be entered",
    async () => {
      chmodSync(job.home, 0o600);
      try {
        const error = await failureOf(client().withSession(job, (session) => session.listTools()));
        expect(error).toMatchObject({
          failure: 'folder',
          message: expect.stringMatching(/ cannot be opened \(EACCES\)$/) as string,
        });
      } finally {
        chmodSync(job.home, 0o700);
      }
    },
  );

  it('logs why the work was not done, also when the caller itself refused it', async () => {
    const refusal = new UpstreamError('refused', 'Not done: a reason');
    await expect(client().withSession(job, () => Promise.reject(refusal))).rejects.toBe(refusal);
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'Upstream job failed',
        fields: { failure: 'refused', reason: 'Not done: a reason' },
      },
    ]);
  });

  it('[error-codes] logs the code of a problem that has one', async () => {
    const problem = new UpstreamError('not-finished', 'No answer', 'BROKERS-01');
    await expect(client().withSession(job, () => Promise.reject(problem))).rejects.toBe(problem);
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'Upstream job failed',
        fields: { failure: 'not-finished', reason: 'No answer', problemCode: 'BROKERS-01' },
      },
    ]);
  });

  it('refuses a relative folder', async () => {
    await expect(
      client().withSession({ ...job, home: 'people/p1' }, (session) => session.listTools()),
    ).rejects.toThrow(/absolute/);
  });
});

describe('[mcp-client] when the server misbehaves', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'unlisted-mcp-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true });
  });

  it.each(['hang', 'stubborn'])(
    'gives up after the time limit and leaves nothing running (%s)',
    async (tool) => {
      let pid = 0;
      const error = await failureOf(
        client().withSession(job, async (session) => {
          pid = await pidOf(session);
          return session.callTool(tool, {}, { timeoutMs: 100 });
        }),
      );
      expect(error.failure).toBe('timeout');
      expect(error.message).toContain(tool);
      expect(pid).toBeGreaterThan(0);
      expect(isRunning(pid)).toBe(false);
    },
  );

  it('interrupts first, so upstream can remove its temporary files', async () => {
    const file = join(directory, 'tidied');
    await failureOf(
      client({ stopGraceMs: 5000 }).withSession(job, (session) =>
        session.callTool('tidy', { file }, { timeoutMs: 100 }),
      ),
    );
    expect(readFileSync(file, 'utf8')).toBe('tidied');
  });

  it('applies the time limit to starting up too', async () => {
    const error = await failureOf(
      client({ timeoutMs: 300 }, scriptedServer('mute')).withSession(job, (session) =>
        session.listTools(),
      ),
    );
    expect(error.failure).toBe('timeout');
  });

  it('refuses further calls after a failure, even if the caller caught it', async () => {
    await client().withSession(job, async (session) => {
      await failureOf(session.callTool('hang', {}, { timeoutMs: 100 }));
      expect((await failureOf(session.callTool('look'))).failure).toBe('timeout');
    });
  });

  it('says that the program could not be started', async () => {
    const error = await failureOf(
      client({}, anyCommand(join(directory, 'no-python'), [])).withSession(job, (session) =>
        session.listTools(),
      ),
    );
    expect(error).toMatchObject({ failure: 'start', problemCode: 'JOB-02' });
    expect(error.message).toContain('no-python');
  });

  it('reports the exit code when the server stops without answering', async () => {
    const error = await failureOf(
      client().withSession(job, (session) => session.callTool('crash')),
    );
    expect(error.failure).toBe('stopped');
    expect(error.message).toContain('3');
  });

  it.each(['noise', 'otherid', 'rpcerror', 'nottext', 'textnotjson'])(
    'fails on an answer it does not understand (%s)',
    async (tool) => {
      const error = await failureOf(client().withSession(job, (session) => session.callTool(tool)));
      expect(error.failure).toBe('protocol');
    },
  );

  it('stops a server that does not end when its input does', async () => {
    const result = await client().withSession(job, (session) => session.callTool('linger'));
    expect(isRunning((result as unknown as { value: number }).value)).toBe(false);
  });

  it('survives a server that stops reading', async () => {
    const error = await failureOf(
      client().withSession(job, async (session) => {
        await session.callTool('deaf');
        return session.callTool('look', {}, { timeoutMs: 200 });
      }),
    );
    expect(error.failure).toBe('timeout');
  });

  it('is not held up by a server that prints a lot of errors', async () => {
    const result = await client().withSession(job, (session) =>
      session.callTool('chatty', {}, { timeoutMs: 3_000 }),
    );
    expect(result).toEqual({ ok: true, value: 'done' });
  });

  it('returns even if something the server started keeps running', async () => {
    let child = 0;
    try {
      const error = await failureOf(
        client().withSession(job, async (session) => {
          child = ((await session.callTool('parent')) as unknown as { value: number }).value;
          return session.callTool('hang', {}, { timeoutMs: 100 });
        }),
      );
      expect(error.failure).toBe('timeout');
      // Only the server itself is killed: see JsonRpcProcess.
      expect(isRunning(child)).toBe(true);
    } finally {
      if (child > 0) process.kill(child, 'SIGKILL');
    }
  });

  it('accepts an answer far larger than any upstream gives', async () => {
    const result = await client().withSession(job, (session) =>
      session.callTool('flood', { length: '10000000' }),
    );
    expect((result as unknown as { value: string }).value).toHaveLength(10_000_000);
  });

  it('limits each answer, not all the answers of a session together', async () => {
    const lengths = await client().withSession(job, async (session) => {
      const first = await session.callTool('flood', { length: '10000000' });
      const second = await session.callTool('flood', { length: '10000000' });
      return [first, second].map((result) => (result as unknown as { value: string }).value.length);
    });
    expect(lengths).toEqual([10_000_000, 10_000_000]);
  });

  it('gives up on an answer without a reasonable end', async () => {
    const error = await failureOf(
      client().withSession(job, (session) => session.callTool('flood', { length: '20000000' })),
    );
    expect(error.failure).toBe('protocol');
    expect(error.message).toMatch(/flood.*too large/);
  });

  it('stops the server when the work itself fails, and passes that failure on', async () => {
    let pid = 0;
    await expect(
      client().withSession(job, async (session) => {
        pid = await pidOf(session);
        throw new Error('the work failed');
      }),
    ).rejects.toThrow('the work failed');
    expect(pid).toBeGreaterThan(0);
    expect(isRunning(pid)).toBe(false);
  });
});

describe('[mcp-client] a server that ends badly after its last answer', { timeout: 30_000 }, () => {
  /** Long enough for a server that ends by itself, also on a busy machine. */
  const PATIENT = { stopGraceMs: 10_000 };
  const warnings = () => logger.entries.filter(({ level }) => level === 'warn');

  /** One warning, in which nothing is that the server printed. */
  function expectOneWarning(fields: Readonly<Record<string, unknown>>): void {
    expect(warnings()).toEqual([
      {
        level: 'warn',
        message: 'Upstream did not end properly after its last answer. All its answers had come',
        fields,
      },
    ]);
    expect(logger.contains(PASSWORD)).toBe(false);
  }

  it.each<[string, string, Record<string, string>, Record<string, unknown>]>([
    ['has to be interrupted', 'linger', {}, { ending: 'interrupted', signal: 'SIGINT' }],
    ['has to be killed', 'lingerstubborn', {}, { ending: 'killed', signal: 'SIGKILL' }],
    ['has an exit code', 'endbadly', { code: '5' }, { ending: 'failed', exitCode: 5 }],
    ['gets a signal', 'endbadly', { signal: 'SIGTERM' }, { ending: 'failed', signal: 'SIGTERM' }],
    // As the system does when the memory is full. It was not the app.
    [
      'is killed by somebody else',
      'endbadly',
      { signal: 'SIGKILL' },
      { ending: 'failed', signal: 'SIGKILL' },
    ],
    ['prints half a line more', 'talkon', {}, { ending: 'unasked-output', exitCode: 0 }],
    [
      'prints more and stays',
      'talkon',
      { end: '\n', busy: 'stubborn' },
      { ending: 'unasked-output', signal: 'SIGKILL' },
    ],
    // That it hung says more than the half line.
    [
      'prints half a line more and has to be interrupted',
      'talkon',
      { busy: 'yes' },
      { ending: 'interrupted', signal: 'SIGINT' },
    ],
    [
      'prints half a line more and has to be killed',
      'talkon',
      { busy: 'stubborn' },
      { ending: 'killed', signal: 'SIGKILL' },
    ],
  ])('gives one warning when it %s, and its answers count', async (_, tool, args, fields) => {
    // The server has to print and to end within that time, also on a busy machine.
    const result = await client({ stopGraceMs: 1_000 }).withSession(job, (session) =>
      session.callTool(tool, args),
    );
    expect(result).toMatchObject({ ok: true });
    expectOneWarning(fields);
  });

  it('says it also when the caller could not use the answers', async () => {
    const work = client(PATIENT).withSession(job, async (session) => {
      await session.callTool('endbadly', { code: '5' });
      throw new Error('the work failed');
    });
    await expect(work).rejects.toThrow('the work failed');
    expectOneWarning({ ending: 'failed', exitCode: 5 });
  });

  it.each(['look', 'refuse', 'chatty'])(
    'says nothing when it ends as it should (%s)',
    async (tool) => {
      await client(PATIENT).withSession(job, (session) => session.callTool(tool));
      expect(warnings()).toEqual([]);
    },
  );

  it('says nothing of what a call has said already', async () => {
    await client().withSession(job, async (session) => {
      await failureOf(session.callTool('stubborn', {}, { timeoutMs: 100 }));
    });
    expect(warnings()).toEqual([]);

    // The process ends between two calls, so only the second one can say it.
    const error = await failureOf(
      client().withSession(job, async (session) => {
        const pid = await pidOf(session);
        process.kill(pid, 'SIGKILL');
        await vi.waitFor(() => {
          expect(isRunning(pid)).toBe(false);
        }, 10_000);
        return session.callTool('look');
      }),
    );
    expect(error.failure).toBe('stopped');
    expect(warnings()).toMatchObject([
      { message: 'Upstream job failed', fields: { failure: 'stopped' } },
    ]);
  });

  it.each([
    ['linger', []],
    ['lingerstubborn', [{ fields: { ending: 'killed', signal: 'SIGKILL' } }]],
  ])(
    'does not blame it for the interrupt that the app wanted, only for ignoring it (%s)',
    async (tool, expected) => {
      const controller = new AbortController();
      const work = client({ stopGraceMs: 1_000 }).withSession(
        job,
        async (session) => {
          const answer = await session.callTool(tool);
          controller.abort();
          return answer;
        },
        controller.signal,
      );
      expect(await work).toMatchObject({ ok: true });
      expect(warnings()).toMatchObject(expected);
    },
  );

  it('says nothing more later on, once it was killed', async () => {
    const stopGraceMs = 500;
    await client({ stopGraceMs }).withSession(job, (session) => session.callTool('lingerstubborn'));
    await new Promise((resolve) => setTimeout(resolve, stopGraceMs + 200));
    expectOneWarning({ ending: 'killed', signal: 'SIGKILL' });
  });

  it('says what the system said when it refused to stop it, and it ended by itself soon after', async () => {
    refuseSignals();
    await client({ stopGraceMs: 1_000 }).withSession(job, (session) =>
      session.callTool('endlate', { after: '1500' }),
    );
    expectOneWarning({ ending: 'interrupted', exitCode: 0, refused: 'EPERM' });
  });

  // If its job ended, the next one would use the folder at the same time, and could write to a company twice.
  it('says once that it goes on when the system refuses to stop it, and its job ends only after it', async () => {
    const signals = refuseSignals();
    const order: string[] = [];
    let pid = 0;
    const work = client().withSession(job, async (session) => {
      const answer = await session.callTool('linger');
      pid = (answer as unknown as { value: number }).value;
      return answer;
    });
    const ended = work.finally(() => order.push('its job has ended'));
    const other = { ...job, home: join(job.home, 'other') };
    mkdirSync(other.home);
    try {
      await vi.waitFor(() => {
        expect(warnings()).toHaveLength(1);
      }, 10_000);
      expect(signals).toEqual(['SIGINT', 'SIGKILL']);
      // Gives its job the time that a whole other one takes on this machine.
      await client(PATIENT).withSession(other, (session) => session.callTool('look'));
      order.push('another job has ended');
      expect(isRunning(pid)).toBe(true);
    } finally {
      if (pid > 0) process.kill(pid, 'SIGKILL');
    }
    expect(await ended).toMatchObject({ ok: true });
    expect(order).toEqual(['another job has ended', 'its job has ended']);
    expect(warnings()).toEqual([
      {
        level: 'warn',
        message:
          'Upstream goes on although the app tried to kill it. Its job, and all others in that folder, wait until it has ended',
        fields: { refused: 'EPERM' },
      },
    ]);
    expect(logger.contains(PASSWORD)).toBe(false);
  });
});

describe('[mcp-client] being told to stop', () => {
  /** A signal that counts who still listens. */
  function countingSignal(): { stop: StopSignal; abort: () => void; listeners: () => number } {
    const controller = new AbortController();
    const { signal } = controller;
    let listeners = 0;
    return {
      stop: {
        get aborted() {
          return signal.aborted;
        },
        addEventListener: (type, listener, options) => {
          listeners += 1;
          signal.addEventListener(type, listener, options);
        },
        removeEventListener: (type, listener) => {
          listeners -= 1;
          signal.removeEventListener(type, listener);
        },
      },
      abort: () => {
        controller.abort();
      },
      listeners: () => listeners,
    };
  }

  it('starts nothing when it was told before', async () => {
    const file = join(job.home, 'started');
    const command = anyCommand(process.execPath, [
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(file)}, '')`,
    ]);
    await failureOf(client({}, command).withSession(job, (session) => session.listTools()));
    expect(existsSync(file)).toBe(true);
    rmSync(file);

    const error = await failureOf(
      client({}, command).withSession(job, (session) => session.listTools(), AbortSignal.abort()),
    );
    expect(error.failure).toBe('cancelled');
    expect(existsSync(file)).toBe(false);
  });

  it.each(['hang', 'stubborn'])(
    'settles only when the process has ended, also when that has to be killed (%s)',
    async (tool) => {
      const { stop, abort, listeners } = countingSignal();
      let pid = 0;
      const error = await failureOf(
        client().withSession(
          job,
          async (session) => {
            pid = await pidOf(session);
            expect(listeners()).toBe(1);
            const call = session.callTool(tool);
            abort();
            await failureOf(call);
            expect(isRunning(pid)).toBe(true);
            return call;
          },
          stop,
        ),
      );
      expect(error.failure).toBe('cancelled');
      expect(pid).toBeGreaterThan(0);
      expect(isRunning(pid)).toBe(false);
      expect(listeners()).toBe(0);
    },
  );

  it('interrupts first, so upstream can remove its temporary files', async () => {
    const file = join(job.home, 'tidied');
    const { stop, abort } = countingSignal();
    await failureOf(
      client({ stopGraceMs: 60_000 }).withSession(
        job,
        async (session) => {
          const call = session.callTool('tidy', { file });
          // Its answer to nothing else would tell that it began, so this waits for its own mark.
          await vi.waitFor(() => {
            expect(existsSync(`${file}.begun`)).toBe(true);
          });
          abort();
          return call;
        },
        stop,
      ),
    );
    expect(readFileSync(file, 'utf8')).toBe('tidied');
  });

  it('is told while upstream starts up', async () => {
    const { stop, abort } = countingSignal();
    const work = client({}, scriptedServer('mute')).withSession(
      job,
      (session) => session.listTools(),
      stop,
    );
    setTimeout(abort, 50);
    expect((await failureOf(work)).failure).toBe('cancelled');
  });

  it('starts no other call when it is told between two', async () => {
    const { stop, abort } = countingSignal();
    const error = await failureOf(
      client().withSession(
        job,
        async (session) => {
          await session.callTool('look');
          abort();
          return session.callTool('look');
        },
        stop,
      ),
    );
    expect(error.failure).toBe('cancelled');
  });

  it('does not wait for a server that lingers, and keeps the result of work that was done', async () => {
    const { stop, abort } = countingSignal();
    // Without the signal, this would wait for a minute.
    const result = await client({ stopGraceMs: 60_000 }).withSession(
      job,
      async (session) => {
        const answer = await session.callTool('linger');
        setTimeout(abort, 50);
        return answer;
      },
      stop,
    );
    expect(isRunning((result as unknown as { value: number }).value)).toBe(false);
  });

  it('leaves no listener behind when nobody told it', async () => {
    const { stop, listeners } = countingSignal();
    await client().withSession(job, (session) => session.callTool('look'), stop);
    await failureOf(client().withSession(job, (session) => session.callTool('crash'), stop));
    expect(listeners()).toBe(0);
  });

  it('has killed the process well before the 6.5 seconds that the app gives a job', () => {
    expect(STOP_GRACE_MS).toBeLessThanOrEqual(3_000);
  });
});

describe('[mcp-client] the interrupt of a call that is under way', () => {
  const WHY = new Error('Enough letters for now');
  const warnings = (): unknown[] => logger.entries.filter(({ level }) => level === 'warn');

  it('ends the call with the reason that it is given and the session with it, and logs no failure', async () => {
    const file = join(job.home, 'tidied');
    let isOut = false;
    const work = client({ stopGraceMs: 60_000 }).withSession(job, async (session) => {
      const call = session.callTool('tidy', { file });
      await vi.waitFor(() => {
        expect(existsSync(`${file}.begun`)).toBe(true);
      });
      isOut = session.interrupt(WHY);
      await expect(call).rejects.toBe(WHY);
      // Nothing can go on in it.
      expect(session.interrupt(new Error('Another reason'))).toBe(false);
      await expect(session.callTool('look')).rejects.toMatchObject({ failure: 'cancelled' });
      return call;
    });
    await expect(work).rejects.toBe(WHY);
    expect(isOut).toBe(true);
    // It settled only once the process had ended, which had time to clean up.
    expect(readFileSync(file, 'utf8')).toBe('tidied');
    expect(warnings()).toEqual([]);
  });

  it('does nothing before a call, after its answer, or after the job was told to stop', async () => {
    const controller = new AbortController();
    const error = await failureOf(
      client().withSession(
        job,
        async (session) => {
          expect(session.interrupt(WHY)).toBe(false);
          await session.callTool('look');
          expect(session.interrupt(WHY)).toBe(false);
          // The session goes on as before.
          await session.callTool('look');
          const call = session.callTool('hang');
          controller.abort();
          expect(session.interrupt(WHY)).toBe(false);
          return call;
        },
        controller.signal,
      ),
    );
    expect(error.failure).toBe('cancelled');
  });

  it('says when the system does not let it out, and settles only once the process has ended', async () => {
    refuseSignals();
    let pid = 0;
    let isOut: boolean | undefined;
    const work = client({ stopGraceMs: 5_000 }).withSession(job, async (session) => {
      pid = await pidOf(session);
      const call = session.callTool('slow');
      isOut = session.interrupt(WHY);
      return call;
    });
    await expect(work).rejects.toBe(WHY);
    expect(isOut).toBe(false);
    expect(pid).toBeGreaterThan(0);
    expect(isRunning(pid)).toBe(false);
  });
});

describe('[no-secrets-in-logs] what the MCP client logs and throws', () => {
  it('logs the tool and outcome, but no arguments, answers or refusals', async () => {
    await client().withSession(job, async (session) => {
      await session.callTool('look', { name: 'Alex Example' });
      await session.callTool('refuse', { name: 'Alex Example' });
    });
    expect(logger.entries.map((entry) => entry.fields)).toEqual([
      { tool: 'look', ok: true },
      { tool: 'refuse', ok: false },
    ]);
    expect(logger.contains('Alex')).toBe(false);
    expect(logger.contains(PASSWORD)).toBe(false);
  });

  it.each(['crash', 'noise', 'rpcerror'])(
    'keeps what the server printed out of the log and the error (%s)',
    async (tool) => {
      const error = await failureOf(client().withSession(job, (session) => session.callTool(tool)));
      expect(logger.entries.some((entry) => entry.level === 'warn')).toBe(true);
      expect(logger.contains(PASSWORD)).toBe(false);
      expect(`${error.message} ${String(error.cause)} ${JSON.stringify(error)}`).not.toContain(
        PASSWORD,
      );
    },
  );

  it('does not repeat a password that the job environment refuses', async () => {
    const refused = client().withSession(
      { ...job, mail: { FDB_SMTP_PASS: `${PASSWORD}\0` } },
      (session) => session.listTools(),
    );
    const error: unknown = await refused.catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      message: expect.stringMatching(/^FDB_SMTP_PASS must/) as string,
    });
    expect(inspect(error, { showHidden: true, depth: null })).not.toContain(PASSWORD);
    expect(logger.contains(PASSWORD)).toBe(false);
  });

  it('does not repeat a value that Node refuses to pass on', async () => {
    // The environment is checked before, so this comes from the command.
    const command = anyCommand(process.execPath, [`${PASSWORD}\0`]);
    const error = await failureOf(
      client({}, command).withSession(job, (session) => session.listTools()),
    );
    expect(error.failure).toBe('start');
    expect(`${error.message} ${String(error.cause)}`).not.toContain(PASSWORD);
  });
});
