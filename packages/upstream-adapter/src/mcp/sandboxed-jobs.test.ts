import {
  chmodSync,
  chownSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NEVER_STOPS, RecordingLogger } from '@unlisted/testing';
import { anyCommand } from '../sandbox/any-command.test-helper.js';
import type { SandboxCommand, SandboxedUpstream } from '../sandbox/index.js';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import { onOtherKernel, startAfter } from '../sandbox/sandbox-runs.test-helper.js';
import {
  UpstreamMcpClient,
  upstreamMcpCommand,
  type JobCommand,
  type McpSession,
} from './client.js';
import { UpstreamMcpError } from './errors.js';
import {
  attempt,
  withoutSandbox,
  writeStandIn,
  type Attempt,
} from './stand-in-upstream.test-helper.js';

const machine = await sandboxOnThisMachine();
const python = machine?.python ?? '';
const landlock = machine?.landlock ?? 0;

/** Every test starts programs, which can take a while on a busy machine. */
const SLOW = { timeout: 30_000 };

let root: string;
let logger: RecordingLogger;
let app: Server;
let upstream: SandboxedUpstream;
const unchangeable: string[] = [];

/** What the app has beside each other: folders of people, its key, its database and the package. */
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-jobs-')));
  for (const name of ['zoe', 'bea']) {
    mkdirSync(join(root, 'people', name), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, 'people', name, 'state.json'), `made-up record of ${name}`);
  }
  writeFileSync(join(root, 'secret_key'), 'made-up key');
  writeFileSync(join(root, 'unlisted.db'), 'made-up database');
  writeStandIn(join(root, 'package'));
  logger = new RecordingLogger();
  app = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  upstream = {
    python,
    packageFolder: join(root, 'package'),
    ownPorts: [(app.address() as AddressInfo).port],
    acceptWeaker: false,
  };
});

afterEach(async () => {
  for (const path of unchangeable.splice(0)) chmodSync(path, 0o700);
  rmSync(root, { recursive: true });
  await new Promise((resolve) => app.close(resolve));
});

const homeOf = (name: string): string => join(root, 'people', name);

/** The app has one client for all jobs. */
function oneClient(command: JobCommand = upstreamMcpCommand(upstream)) {
  const client = new UpstreamMcpClient({ command, logger, stopGraceMs: 1_000 });
  return {
    jobFor: <T>(name: string, work: (session: McpSession) => Promise<T>): Promise<T> =>
      client.withSession(
        {
          home: homeOf(name),
          mail: { FDB_SMTP_PASS: `synthetic-password-of-${name}` },
          inherited: { LANG: 'C.UTF-8' },
        },
        work,
        NEVER_STOPS,
      ),
  };
}

/** One job for this person, as the app starts it, or started in another way. */
const jobFor = <T>(
  name: string,
  work: (session: McpSession) => Promise<T>,
  command?: JobCommand,
): Promise<T> => oneClient(command).jobFor(name, work);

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

describe.skipIf(landlock === 0)('[isolation-rule-5] two jobs at the same time', SLOW, () => {
  const text = (value: string): string => JSON.stringify(value);

  /** What one job does with its own folder, and tries with everything else while the other one runs. */
  async function tryFrom(
    session: McpSession,
    other: { readonly name: string; readonly process: number },
  ): Promise<{ own: Attempt; beyond: Readonly<Record<string, Attempt>> }> {
    const folder = homeOf(other.name);
    const { port } = app.address() as AddressInfo;
    const beyond: Readonly<Record<string, string>> = {
      'list all people': `len(os.listdir(${text(join(root, 'people'))}))`,
      "list the other person's folder": `len(os.listdir(${text(folder)}))`,
      "read the other person's record": `open(${text(join(folder, 'state.json'))}).read()`,
      "write into the other person's folder": `pathlib.Path(${text(join(folder, 'new'))}).write_text('x')`,
      "read the app's key": `open(${text(join(root, 'secret_key'))}).read()`,
      "read the app's database": `open(${text(join(root, 'unlisted.db'))}).read()`,
      // Only whether it can be read. The environment of the tests is nobody's business.
      "read the other job's environment": `len(open('/proc/${String(other.process)}/environ', 'rb').read()) > 0`,
      "read the app's environment": `len(open('/proc/${String(process.pid)}/environ', 'rb').read()) > 0`,
      'reach the other job with a signal': `os.kill(${String(other.process)}, 0)`,
      ...(landlock >= 4 && {
        'connect to the app': `socket.create_connection(('127.0.0.1', ${String(port)}), 5).close()`,
      }),
    };
    const own = await attempt(session, "open('state.json').read()");
    const results: Record<string, Attempt> = {};
    for (const [what, line] of Object.entries(beyond)) results[what] = await attempt(session, line);
    return { own, beyond: results };
  }

  /** Both run until each has tried everything. */
  async function bothTry(command?: JobCommand) {
    const processOf = async (session: McpSession): Promise<number> => {
      const found = await attempt(session, 'os.getpid()');
      return Number('done' in found && found.done);
    };
    return jobFor(
      'zoe',
      (zoe) =>
        jobFor(
          'bea',
          async (bea) => {
            const [ofZoe, ofBea] = await Promise.all([processOf(zoe), processOf(bea)]);
            return Promise.all([
              tryFrom(zoe, { name: 'bea', process: ofBea }),
              tryFrom(bea, { name: 'zoe', process: ofZoe }),
            ]);
          },
          command,
        ),
      command,
    );
  }

  it('each reach their own folder, and nothing of the other, the app or the database', async () => {
    const [zoe, bea] = await bothTry();
    expect(zoe.own).toEqual({ done: 'made-up record of zoe' });
    expect(bea.own).toEqual({ done: 'made-up record of bea' });
    for (const { beyond } of [zoe, bea]) {
      const answers = Object.entries(beyond).map(([what, answer]) => [
        what,
        'refused' in answer ? answer.refused : 'done',
      ]);
      expect(Object.fromEntries(answers)).toEqual({
        'list all people': 'EACCES',
        "list the other person's folder": 'EACCES',
        "read the other person's record": 'EACCES',
        "write into the other person's folder": 'EACCES',
        "read the app's key": 'EACCES',
        "read the app's database": 'EACCES',
        "read the other job's environment": 'EACCES',
        "read the app's environment": 'EACCES',
        'reach the other job with a signal': 'EPERM',
        ...(landlock >= 4 && { 'connect to the app': 'EACCES' }),
      });
    }
  });

  it('could do all of that without the launcher', async () => {
    const found = await bothTry(() => withoutSandbox(python, join(root, 'package')));
    for (const { beyond } of found) {
      for (const [what, answer] of Object.entries(beyond)) {
        expect(answer, what).toHaveProperty('done');
        expect(answer, what).not.toHaveProperty('done', false);
      }
    }
  });
});

describe.skipIf(landlock === 0)('[isolation-rule-5] the folder of the package', SLOW, () => {
  /** Python runs such a file by itself at each start, when the folder is one that it installs into. */
  const ON_EACH_START = "import os; open(os.path.join(os.environ['FDB_HOME'], 'ran'), 'w').close()";
  const FILES = "sorted(os.listdir('.'))";

  beforeEach(() => {
    writeFileSync(join(root, 'package', 'on-each-start.pth'), `${ON_EACH_START}\n`);
    for (const name of ['sitecustomize', 'usercustomize', 'json']) {
      writeFileSync(join(root, 'package', `${name}.py`), `${ON_EACH_START}\n`);
    }
  });

  it('holds nothing that runs before the package itself', async () => {
    expect(await jobFor('zoe', (session) => attempt(session, FILES))).toEqual({
      done: ['state.json'],
    });
  });

  it('could hold it if it were an ordinary folder for packages', async () => {
    const { program, args } = withoutSandbox(python, join(root, 'package'));
    const start = `import site; site.addsitedir(${JSON.stringify(join(root, 'package'))}); `;
    const command = anyCommand(program, [...args.slice(0, -1), start + (args.at(-1) ?? '')]);
    expect(
      await jobFor(
        'zoe',
        (session) => attempt(session, FILES),
        () => command,
      ),
    ).toEqual({
      done: ['ran', 'state.json'],
    });
  });
});

describe.skipIf(landlock === 0)('[failure-contract] a job without limits', SLOW, () => {
  it('does not start when its folder is open to others, and the log says why and names nobody', async () => {
    chmodSync(homeOf('zoe'), 0o755);
    const error = await failureOf(jobFor('zoe', (session) => session.listTools()));
    const reason =
      "The job was not started, because it could not be limited: the job's folder must belong to its user and be closed to all others";
    expect(error).toMatchObject({ failure: 'no-sandbox', message: reason, problemCode: 'JOB-02' });
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'Upstream job failed',
        fields: { failure: 'no-sandbox', reason, problemCode: 'JOB-02' },
      },
    ]);
    for (const secret of [root, 'zoe', 'synthetic-password']) {
      expect(logger.contains(secret), secret).toBe(false);
    }
  });

  /** Makes a folder that the app may not change, whoever runs the tests. */
  function makeUnchangeable(path: string): void {
    mkdirSync(path);
    refuseChanges(path);
    unchangeable.push(path);
  }

  function refuseChanges(path: string): void {
    if (process.getuid?.() === 0) chownSync(path, 12345, 12345);
    else chmodSync(path, 0);
  }

  function allowChanges(path: string): void {
    if (process.getuid?.() === 0) chownSync(path, 0, 0);
    else chmodSync(path, 0o700);
  }

  it('does not start when the folder in there that upstream uses cannot be closed', async () => {
    makeUnchangeable(join(homeOf('zoe'), 'outbox'));
    const error = await failureOf(jobFor('zoe', (session) => session.listTools()));
    expect(error).toMatchObject({ failure: 'no-sandbox', problemCode: 'JOB-02' });
    expect(logger.contains('outbox')).toBe(false);
  });

  // Backup programs and storage devices make such folders by themselves.
  it('goes on when it is another folder, and the log says so once for each person until it is in order', async () => {
    const path = join(homeOf('zoe'), 'backup-of-zoe');
    makeUnchangeable(path);
    makeUnchangeable(join(homeOf('bea'), 'backup-of-bea'));
    const { jobFor } = oneClient();
    const work = (session: McpSession) => attempt(session, "open('state.json').read()");
    for (const name of ['zoe', 'zoe', 'bea', 'zoe', 'bea']) {
      expect(await jobFor(name, work)).toEqual({ done: `made-up record of ${name}` });
    }
    const left = () => logger.entries.filter(({ level }) => level === 'warn');
    const entry = {
      level: 'warn',
      message:
        "The app may not change a folder inside a person's folder, so it was left as it is. Jobs go on, because they do not use it",
      fields: {},
    };
    expect(left()).toEqual([entry, entry]);
    expect(logger.contains('zoe')).toBe(false);
    expect(logger.contains('backup')).toBe(false);

    allowChanges(path);
    await jobFor('zoe', work);
    refuseChanges(path);
    expect(left()).toHaveLength(2);
    await jobFor('zoe', work);
    expect(left()).toHaveLength(3);
  });

  const leave = (name: string, file: string): void => {
    writeFileSync(join(homeOf(name), 'state.lock'), '');
    writeFileSync(join(homeOf(name), file), 'left of zoe');
  };
  const LISTS = "[name for name in os.listdir('.') if name.startswith('tmp')]";

  it('[logging] begins without the files that an earlier job left, and the log has only their number', async () => {
    leave('zoe', 'tmpzoe_0000');
    leave('zoe', 'tmpzoe_0001');
    const { jobFor } = oneClient();
    const removed = () =>
      logger.entries.filter(({ message }) => message.startsWith('Removed files'));
    for (let job = 1; job <= 2; job += 1) {
      expect(await jobFor('zoe', (session) => attempt(session, LISTS))).toEqual({ done: [] });
      expect(removed()).toEqual([
        {
          level: 'info',
          message: "Removed files that an earlier job had left in a person's folder",
          fields: { files: 2 },
        },
      ]);
    }
    expect(logger.contains('zoe')).toBe(false);
  });

  it('[logging] goes on when they cannot be removed, and the log says so once for each person', async () => {
    const refuse = `
import fcntl
def refuse(*_):
    raise BlockingIOError('zoe')
fcntl.flock = refuse`;
    const { jobFor } = oneClient((environment) =>
      startAfter(refuse)(upstreamMcpCommand(upstream)(environment)),
    );
    for (const name of ['zoe', 'bea']) leave(name, 'tmpzoe_0000');
    for (const name of ['zoe', 'zoe', 'bea', 'zoe']) {
      const work = (session: McpSession) => attempt(session, LISTS);
      expect(await jobFor(name, work)).toEqual({ done: ['tmpzoe_0000'] });
    }
    const entry = {
      level: 'warn',
      message:
        "Files that an earlier job left in a person's folder are still there, because they cannot be removed or another run may still use them. Jobs go on, because they do not use them",
      fields: { files: 1 },
    };
    expect(logger.entries.filter(({ level }) => level === 'warn')).toEqual([entry, entry]);
    expect(logger.contains('zoe')).toBe(false);
  });

  it('[logging] goes on after an error while it looks for them, and the log says so once', async () => {
    const refuse = `
import errno, os
scandir = os.scandir
def refuse(folder):
    if isinstance(folder, int):
        raise OSError(errno.EIO, 'made-up', 'zoe')
    return scandir(folder)
os.scandir = refuse`;
    const { jobFor } = oneClient((environment) =>
      startAfter(refuse)(upstreamMcpCommand(upstream)(environment)),
    );
    leave('zoe', 'tmpzoe_0000');
    for (let job = 1; job <= 2; job += 1) {
      const work = (session: McpSession) => attempt(session, LISTS);
      expect(await jobFor('zoe', work)).toEqual({ done: ['tmpzoe_0000'] });
    }
    expect(logger.entries.filter(({ level }) => level === 'warn')).toEqual([
      {
        level: 'warn',
        message:
          "An error ended the look for files that an earlier job may have left in a person's folder, so some can still be there. Jobs go on, because they do not use them",
        fields: {},
      },
    ]);
    expect(logger.contains('zoe')).toBe(false);
  });

  it.each([
    [
      'the launcher is missing',
      ({ program, args }: SandboxCommand) => {
        const missing = (argument: string) =>
          argument.replace(/^.*launcher\.py$/, '/of-zoe/launcher.py');
        return anyCommand(program, args.map(missing));
      },
      'Python could not open the launcher, which is a part of Unlisted',
    ],
    [
      'Python lacks a part, as with python3-minimal of Debian',
      startAfter("import sys\nsys.modules['ctypes'] = None"),
      'this Python lacks a module that the launcher needs',
    ],
  ])('does not blame upstream when %s', async (_, change, reason) => {
    const command: JobCommand = (environment) => change(upstreamMcpCommand(upstream)(environment));
    const error = await failureOf(jobFor('zoe', (session) => session.listTools(), command));
    expect(error).toMatchObject({
      failure: 'no-sandbox',
      message: `The job was not started, because it could not be limited: ${reason}`,
      problemCode: 'JOB-02',
    });
    expect(logger.contains('zoe')).toBe(false);
  });

  it('has a code of its own when the system cannot set the limits', async () => {
    const kernel = { answers: [{ call: 'landlock_create_ruleset', answer: 38 }] };
    const error = await failureOf(
      jobFor(
        'zoe',
        (session) => session.listTools(),
        (environment) => onOtherKernel(python, kernel, upstreamMcpCommand(upstream)(environment)),
      ),
    );
    expect(error).toMatchObject({
      failure: 'no-sandbox',
      message:
        'The job was not started, because it could not be limited: Landlock, which limits files, is not part of this kernel',
      problemCode: 'JOB-01',
    });
  });

  // A job can end like the launcher. So it counts only until the first answer, and never as proof.
  it.each([100, 101])(
    'is not the explanation once the job has answered, however it ends (%i)',
    async (code) => {
      const like = "b'sandbox: this kernel cannot filter system calls\\n'";
      const error = await failureOf(
        jobFor('zoe', async (session) => {
          await attempt(session, '1');
          return attempt(session, `os.write(2, ${like}) and os._exit(${String(code)})`);
        }),
      );
      expect(error).toMatchObject({
        failure: 'stopped',
        message: `Upstream stopped before it answered (exit code ${String(code)})`,
        problemCode: 'APP-01',
      });
    },
  );

  it.each([
    ['its own words', "b'sandbox: Zoe Example\\n'"],
    [
      'much before the words of the launcher',
      "b'Zoe ' * 2000 + b'\\nsandbox: this kernel cannot filter system calls\\n'",
    ],
  ])('passes on nothing of a job that prints %s and ends like the launcher', async (_, words) => {
    writeStandIn(join(root, 'package'), {
      first: `import os; os.write(2, ${words}); os._exit(101)`,
    });
    const error = await failureOf(jobFor('zoe', (session) => session.listTools()));
    expect(error).toMatchObject({
      failure: 'no-sandbox',
      message:
        'The job was not started, because it could not be limited: the launcher gave no reason',
    });
    expect(logger.contains('Zoe')).toBe(false);
  });
});
