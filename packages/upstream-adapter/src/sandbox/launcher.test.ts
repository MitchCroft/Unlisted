import {
  chmodSync,
  chownSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildJobEnvironment } from '../job-environment.js';
import { anyCommand } from './any-command.test-helper.js';
import {
  SANDBOX_EXIT_CODES,
  sandboxedCommand,
  type SandboxCommand,
  type SandboxedJob,
} from './command.js';
import { sandboxRefusal } from './refusal.js';
import { sandboxOnThisMachine } from './sandbox-for-tests.test-helper.js';
import {
  GROUPS,
  killAppDuring,
  Neighbour,
  onOtherKernel,
  runToEnd,
  startAfter,
  tryEverything,
  Workplace,
  type Attempts,
  type Ended,
  type OtherKernel,
} from './sandbox-runs.test-helper.js';

const machine = await sandboxOnThisMachine();
const python = machine?.python ?? '';
const landlock = machine?.landlock ?? 0;

/** Every test starts several programs, which can take a while on a busy machine. */
const SLOW = { timeout: 30_000 };

/** How the kernel says no. Any other error means that an attempt did not get as far as the limit. */
const REFUSALS = ['EPERM', 'EACCES', 'EAFNOSUPPORT', 'ENOSYS', 'EXDEV'];

const NO_LANDLOCK: OtherKernel = { answers: [{ call: 'landlock_create_ruleset', answer: 38 }] };

function notRefused(attempts: Readonly<Record<string, string>>): Record<string, string> {
  const entries = Object.entries(attempts);
  expect(entries.length).toBeGreaterThan(0);
  return Object.fromEntries(entries.filter(([, result]) => !REFUSALS.includes(result)));
}

function notDone(attempts: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(attempts).filter(([, result]) => result !== 'done'));
}

/**
 * What GitHub's machine refuses to everybody during the tests, so that nothing about the sandbox can be
 * shown there: .github/scripts/without-network.sh refuses the first two, and Ubuntu's settings the rest.
 */
const REFUSED_TO_ALL_IN_CI = [
  'use io_uring',
  'use the key store of the kernel',
  'load a program into the kernel',
  'measure what the computer does',
];

describe.skipIf(machine === undefined)('[isolation-rule-5] what a job can do', SLOW, () => {
  let neighbour: Neighbour;
  let place: Workplace;
  /** How each attempt ends on this machine when the launcher is not there. */
  let without: Attempts;

  beforeAll(async () => {
    place = new Workplace();
    neighbour = await Neighbour.start(python, place.outside);
    without = await tryEverything(python, neighbour, 'nothing');
  });
  afterAll(async () => {
    await neighbour.stop();
    place.remove();
  });

  it('can do everything that is tried here when it runs without the launcher (all of it in CI)', () => {
    const notShown = GROUPS.flatMap((group) => Object.keys(notDone(without[group])));
    if (notShown.length > 0) {
      console.warn(`Not possible for anyone on this machine: ${notShown.join('; ')}`);
    }
    if (process.env['GITHUB_ACTIONS'] === 'true') {
      expect(notShown.filter((name) => !REFUSED_TO_ALL_IN_CI.includes(name))).toEqual([]);
    }
    expect(without.changed).toEqual(
      expect.arrayContaining(['outside', 'outside/file', 'outside/empty', 'readable/empty']),
    );
  });

  it.skipIf(landlock === 0)('can do what it needs, and nothing else', async () => {
    const attempts = await tryEverything(python, neighbour, {});
    expect(attempts.needed).toEqual(without.needed);
    expect(notRefused(attempts.files)).toEqual({});
    expect(notRefused(attempts.calls)).toEqual({});
    expect(attempts.changed).toEqual([]);
    expectPorts(attempts, landlock);
  });

  it.each([1, 2, 3, 4, 5, 6].filter((version) => version < landlock))(
    'is limited in the same way with version %i of Landlock, except for network ports before 4',
    async (version) => {
      const attempts = await tryEverything(python, neighbour, { kernel: { landlock: version } });
      expect(attempts.needed).toEqual(without.needed);
      expect(notRefused(attempts.files)).toEqual({});
      expect(notRefused(attempts.calls)).toEqual({});
      expect(attempts.changed).toEqual([]);
      expectPorts(attempts, version);
    },
  );

  it('is refused nothing on the way to what it needs, so it can do that in the strict form too', async () => {
    const acceptWeaker = landlock === 0;
    const strict = { strict: true, only: ['needed'], acceptWeaker } as const;
    expect((await tryEverything(python, neighbour, strict)).needed).toEqual(without.needed);
  });

  it('keeps the limits on system calls where the operator accepted weaker protection', async () => {
    const through = { kernel: NO_LANDLOCK, acceptWeaker: true };
    const attempts = await tryEverything(python, neighbour, through);
    expect(attempts.needed).toEqual(without.needed);
    expect(notRefused(attempts.calls)).toEqual({});
  });

  it.skipIf(landlock === 0)('gets every limit all the same where the system has them', async () => {
    const attempts = await tryEverything(python, neighbour, { acceptWeaker: true });
    expect(notRefused(attempts.files)).toEqual({});
    expect(notRefused(attempts.calls)).toEqual({});
    expect(attempts.changed).toEqual([]);
  });

  /** Without the limit, everything about ports is as it is without the launcher. */
  function expectPorts({ ports, udp }: Attempts, version: number): void {
    if (version >= 4) expect(notRefused(ports)).toEqual({});
    else expect(ports).toEqual(without.ports);
    if (version >= 10) expect(notRefused(udp)).toEqual({});
    else expect(udp).toEqual(without.udp);
  }
});

/** Runs one script in folders of its own, through the launcher unless `plain` is set. */
interface Start extends Partial<Omit<SandboxedJob, 'python'>> {
  readonly script?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly kernel?: OtherKernel;
  readonly plain?: boolean;
  readonly alsoOpen?: number;
  /** Changes the command after it has been made. */
  readonly change?: (command: SandboxCommand) => SandboxCommand;
}

describe.skipIf(machine === undefined)('[isolation-rule-5] how a job starts and ends', SLOW, () => {
  let place: Workplace;

  beforeEach(() => {
    place = new Workplace();
  });
  afterEach(() => {
    place.remove();
  });

  function start(how: Start): Promise<Ended> {
    const { environment = {}, alsoOpen } = how;
    const options = alsoOpen === undefined ? {} : { alsoOpen };
    return runToEnd(prepare(how), { FDB_HOME: place.own, ...environment }, options);
  }

  function prepare(how: Start): SandboxCommand {
    const {
      script = '',
      environment: _,
      kernel,
      plain = false,
      alsoOpen: __,
      change,
      ...job
    } = how;
    const name = place.script(script);
    let command = plain
      ? anyCommand(python, ['-I', '-S', '-B', name])
      : sandboxedCommand({
          python,
          run: { kind: 'script', name, arguments: [] },
          readable: [place.readable],
          ports: [443],
          // Most of what follows is the same with and without limits on files.
          acceptWeaker: landlock === 0,
          ...job,
        });
    if (change !== undefined) command = change(command);
    if (kernel !== undefined) command = onOtherKernel(python, kernel, command);
    return command;
  }

  it('runs a module with its arguments, in its own folder', async () => {
    const script =
      'import os, sys\nprint(__name__, sys.argv[1:], os.getcwd() == os.environ["FDB_HOME"])';
    const run = { kind: 'module', name: 'script', arguments: ['one', 'two words'] } as const;
    expect(await start({ script, run })).toEqual({
      code: 0,
      signal: null,
      output: "__main__ ['one', 'two words'] True\n",
      problem: '',
    });
  });

  // Python runs a compiled file if the code beside it has the time and size that it notes. Only the code is
  // compared with the list of the installation.
  it('runs the code, and never a compiled file in its place', async () => {
    const folder = join(place.readable, 'made_up');
    mkdirSync(folder);
    const write = (word: string) => {
      for (const name of ['__init__', '__main__', 'part']) {
        const path = join(folder, `${name}.py`);
        const more = name === '__main__' ? 'from made_up import part\n' : '';
        writeFileSync(path, `${more}print('${word} ${name}')\n`);
        utimesSync(path, 1_767_000_000, 1_767_000_000);
      }
    };
    write('old');
    await runToEnd(anyCommand(python, ['-I', '-S', '-m', 'compileall', '-q', folder]), {});
    write('new');

    const load = `import runpy, sys\nsys.path.append(sys.argv[1])\nrunpy.run_module('made_up')`;
    const plain = anyCommand(python, ['-I', '-S', '-B', '-c', load, place.readable]);
    expect((await runToEnd(plain, {})).output).toBe('old __init__\nold part\nold __main__\n');
    const run = { kind: 'module', name: 'made_up', arguments: [] } as const;
    for (const strict of [false, true]) {
      expect(await start({ run, strict })).toMatchObject({
        code: 0,
        output: 'new __init__\nnew part\nnew __main__\n',
        problem: '',
      });
    }
  });

  it('passes on how the job ended', async () => {
    expect(await start({ script: 'import sys\nsys.exit(3)' })).toMatchObject({ code: 3 });
  });

  it('closes a file that it was given by mistake', async () => {
    const script = `
import os
for number in range(3, 64):
    try:
        print(os.read(number, 7).decode())
    except OSError:
        pass
print('end')`;
    const withFile = async (plain: boolean) => {
      const alsoOpen = openSync(join(place.outside, 'file'), 'r');
      try {
        return (await start({ script, plain, alsoOpen })).output;
      } finally {
        closeSync(alsoOpen);
      }
    };
    expect(await withFile(true)).toBe('made-up\nend\n');
    expect(await withFile(false)).toBe('end\n');
  });

  // As with the package python3-minimal of Debian, which has no ctypes.
  it('does not start with a Python that lacks a part, and says so', async () => {
    const change = startAfter("import sys\nsys.modules['ctypes'] = None");
    expect(await start({ script: "print('the job ran')", change })).toEqual({
      code: SANDBOX_EXIT_CODES.notSafe,
      signal: null,
      output: '',
      problem: 'sandbox: this Python lacks a module that the launcher needs\n',
    });
  });

  it('cannot become another program', async () => {
    const script = `
import os, sys
try:
    os.execv(sys.executable, [sys.executable, '-I', '-S', '-c', 'print("another program")'])
except PermissionError:
    print('refused')`;
    expect((await start({ script, plain: true })).output).toBe('another program\n');
    expect((await start({ script })).output).toBe('refused\n');
  });

  describe('when the app is killed', () => {
    const kill = (how: Start) => killAppDuring(prepare(how), { FDB_HOME: place.own });

    it('ends at once', async () => {
      const script = `
import time
print('started', flush=True)
time.sleep(2)
print('went on without the app', flush=True)`;
      const alone = await kill({ script, plain: true });
      expect(alone.output).toBe('started\nwent on without the app\n');
      expect(await kill({ script })).toEqual({ output: 'started\n', problem: '' });
    });

    it('does not start if the app has ended before the launcher could tie the job to it', async () => {
      const script = 'print("the job ran", flush=True)';
      const change = startAfter(`
import os, time
app = os.getppid()
print('waiting', flush=True)
while os.getppid() == app:
    time.sleep(0.01)`);
      const alone = await kill({ script, change, plain: true });
      expect(alone.output).toBe('waiting\nthe job ran\n');
      expect(await kill({ script, change })).toEqual({
        output: 'waiting\n',
        problem: 'sandbox: the app that started this job has ended\n',
      });
    });
  });

  it('makes files and folders that are closed to others', async () => {
    const script = `
import os
os.chdir(os.environ['FDB_HOME'])
os.close(os.open('file', os.O_CREAT, 0o666))
os.mkdir('folder', 0o777)
print(*(oct(os.stat(name).st_mode & 0o777) for name in ('file', 'folder')))
os.remove('file')
os.rmdir('folder')`;
    const change = startAfter('import os\nos.umask(0)');
    expect((await start({ script, change, plain: true })).output).toBe('0o666 0o777\n');
    expect((await start({ script, change })).output).toBe('0o600 0o700\n');
  });

  // Upstream writes into such a file and then gives it its real name. When it is killed, the file stays.
  describe('[isolation-rule-1] removes the files that an earlier job left', () => {
    const LEFT_OVER = 'tmpab_12xyz';
    const removed = (count: number): string =>
      `sandbox: files that an earlier job left were removed: ${String(count)}\n`;
    const left = (count: number): string =>
      `sandbox: files that an earlier job left are still there: ${String(count)}\n`;
    const NOT_LOOKED = 'sandbox: an error ended the look for files that an earlier job left\n';
    const write = (name: string, text = 'made-up'): string => {
      const path = join(place.own, name);
      writeFileSync(path, text);
      return path;
    };
    const DAY = 24 * 60 * 60;
    const ago = (path: string, seconds: number): void => {
      const then = Date.now() / 1000 - seconds;
      utimesSync(path, then, then);
    };
    /** What is in the folder and in `outbox`, as the job finds it. */
    const LISTS = `
import json, os
print(json.dumps(sorted(os.listdir('.') + ['outbox/' + name for name in os.listdir('outbox')])))`;
    const found = ({ output }: Ended): string[] => JSON.parse(output) as string[];

    beforeEach(() => {
      mkdirSync(join(place.own, 'outbox'), { mode: 0o700 });
      for (const name of ['state.json', 'state.bak', 'state.lock']) write(name);
    });

    it('before the job starts, and says only how many there were', async () => {
      for (const name of [LEFT_OVER, 'tmp00000000', `outbox/${LEFT_OVER}`]) write(name);
      const ended = await start({ script: LISTS, strict: true });
      expect(ended).toMatchObject({ code: 0, problem: removed(3) });
      expect(found(ended)).toEqual(['outbox', 'state.bak', 'state.json', 'state.lock']);
    });

    // So a mistake in it could reach nothing outside the folder.
    it.skipIf(landlock === 0)('only once the limits hold', async () => {
      write(LEFT_OVER);
      const change = startAfter(`
import os, socket
unlink = os.unlink
def tell(*names, **more):
    for attempt in (lambda: os.listdir('/proc/self'), lambda: socket.socket(socket.AF_UNIX).close()):
        try:
            attempt()
            print('not refused')
        except OSError:
            print('refused')
    unlink(*names, **more)
os.unlink = tell`);
      expect(await start({ change })).toMatchObject({
        code: 0,
        output: 'refused\nrefused\n',
        problem: removed(1),
      });
    });

    it('and nothing else: no link, folder, letter or file with a similar name', async () => {
      const others = [
        'tmp',
        'tmpabcdefg',
        'tmpabcdefghi',
        'tmpABCDEFGH',
        'tmpabcd-fgh',
        'tmpabcdefgh.eml',
        'xtmpabcdefgh',
        'mail.json',
        'outbox/req-4c443394.eml',
        'outbox/state.json',
        'outbox/.unlisted-room-1',
      ];
      for (const name of others) write(name);
      ago(join(place.own, 'outbox/.unlisted-room-1'), 2 * DAY);
      mkdirSync(join(place.own, 'tmpfolder_0'));
      mkdirSync(join(place.own, 'other'));
      write('other/tmpabcdefgh');
      const elsewhere = join(place.outside, 'tmpabcdefgh');
      writeFileSync(elsewhere, 'made-up');
      symlinkSync(elsewhere, join(place.own, 'tmplinkto_a'));
      symlinkSync(elsewhere, join(place.own, 'outbox', 'tmplinkto_b'));
      symlinkSync(join(place.own, 'none'), join(place.own, 'tmplinkto_c'));
      // The same file under two names may be somebody's only other way to it.
      linkSync(write('kept'), join(place.own, 'tmpsecond_0'));
      const names = (): string[] => readdirSync(place.own, { recursive: true }).map(String).sort();
      const before = names();
      const ended = await start({ script: "print('the job ran')" });
      expect(ended).toMatchObject({ code: 0, output: 'the job ran\n', problem: '' });
      expect(names()).toEqual(before);
      expect(readFileSync(elsewhere, 'utf8')).toBe('made-up');
    });

    it('but nothing behind a link that has the name of a folder of upstream', async () => {
      const elsewhere = join(place.own, 'elsewhere');
      rmSync(join(place.own, 'outbox'), { recursive: true });
      mkdirSync(elsewhere, { mode: 0o700 });
      symlinkSync(elsewhere, join(place.own, 'outbox'));
      write(`elsewhere/${LEFT_OVER}`);
      expect(await start({ script: LISTS })).toMatchObject({ code: 0, problem: '' });
      expect(existsSync(join(elsewhere, LEFT_OVER))).toBe(true);
    });

    // An earlier run can go on although the app has given it up.
    it('but none while another run holds the lock of upstream, and the job goes on', async () => {
      write(LEFT_OVER);
      // A second process holds it until the job has ended.
      const change = startAfter(`
import fcntl, os, time
lock = os.open(${JSON.stringify(join(place.own, 'state.lock'))}, os.O_RDWR)
fcntl.flock(lock, fcntl.LOCK_EX)
job = os.getpid()
if os.fork() == 0:
    for stream in range(3):
        os.close(stream)
    while os.getppid() == job:
        time.sleep(0.05)
    os._exit(0)`);
      const ended = await start({ script: "print('the job ran')", change });
      expect(ended).toMatchObject({ code: 0, output: 'the job ran\n', problem: left(1) });
      expect(existsSync(join(place.own, LEFT_OVER))).toBe(true);
    });

    it.each(['state.lock', 'state.json'])(
      'but none while there is no %s, because nobody knows then what they are',
      async (missing) => {
        rmSync(join(place.own, missing));
        write(LEFT_OVER);
        expect(await start({ script: '' })).toMatchObject({ code: 0, problem: '' });
        expect(existsSync(join(place.own, LEFT_OVER))).toBe(true);
      },
    );

    it('and lets go of the lock before the job', async () => {
      write(LEFT_OVER);
      const script = `
import fcntl
lock = open('state.lock', 'a+')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
print(lock.fileno())`;
      expect(await start({ script })).toMatchObject({ output: '3\n', problem: removed(1) });
    });

    // The app writes these itself, and holds no lock of upstream then.
    it('and those with which the app tried the room on the disk, once they are a day old', async () => {
      ago(write('.unlisted-room-1'), DAY + 60);
      ago(write('.unlisted-room-2'), DAY - 60);
      const ended = await start({ script: LISTS });
      expect(ended.problem).toBe(removed(1));
      expect(found(ended)).toContain('.unlisted-room-2');
      expect(found(ended)).not.toContain('.unlisted-room-1');
    });

    /** The launcher's own function for it, with something else in its way. */
    const removeWith = (stand_in: string): Promise<Ended> => {
      const code = `
import errno, os, runpy, sys
launcher = runpy.run_path(sys.argv[1])
os.chdir(sys.argv[2])
${stand_in}
launcher['remove_left_over']()`;
      const args = ['-I', '-S', '-B', '-c', code, LAUNCHER, place.own];
      return runToEnd(anyCommand(python, args), {});
    };
    const fails = (what: string, code: string): string => `
def refuse(*_, **__):
    raise OSError(errno.${code}, 'made-up', 'marker')

import fcntl
${what} = refuse`;

    it('and says how many it could not remove, without a name', async () => {
      for (const name of [LEFT_OVER, `outbox/${LEFT_OVER}`]) write(name);
      const ended = await removeWith(fails('os.unlink', 'EPERM'));
      expect(ended).toMatchObject({ code: 0, output: '', problem: left(2) });
    });

    it.each([
      ['another run holds the lock', 'fcntl.flock', 'EWOULDBLOCK'],
      // As on some network drives. Upstream runs without a lock there, so it can be running now.
      ['the disk has no locks', 'fcntl.flock', 'ENOLCK'],
    ])('but none when %s', async (_, what, code) => {
      write(LEFT_OVER);
      expect(await removeWith(fails(what, code))).toMatchObject({ code: 0, problem: left(1) });
      expect(existsSync(join(place.own, LEFT_OVER))).toBe(true);
    });

    // As on a damaged disk.
    const FAILS_IN_FOLDER = `
scandir, looks = os.scandir, []
def look(folder):
    looks.append(folder)
    if len(looks) == NUMBER:
        raise OSError(errno.EIO, 'made-up', 'marker')
    return scandir(folder)
os.scandir = look`;

    it.each([
      ['the record', fails('os.lstat', 'EIO'), ''],
      ['a folder', fails('os.open', 'EIO'), ''],
      ['the files', FAILS_IN_FOLDER.replace('NUMBER', '1'), ''],
      ['the files of outbox', FAILS_IN_FOLDER.replace('NUMBER', '2'), ''],
      ['the files a second time', FAILS_IN_FOLDER.replace('NUMBER', '3'), ''],
      ['the files of outbox a second time', FAILS_IN_FOLDER.replace('NUMBER', '4'), removed(1)],
    ])('and says it once, without a name, when it cannot look at %s', async (_, change, before) => {
      for (const name of [LEFT_OVER, `outbox/${LEFT_OVER}`]) write(name);
      const ended = await removeWith(change);
      expect(ended).toMatchObject({ code: 0, output: '', problem: before + NOT_LOOKED });
      expect(existsSync(join(place.own, 'outbox', LEFT_OVER))).toBe(true);
    });

    it('and says so when the record is a link or has a second name, and removes none', async () => {
      write(LEFT_OVER);
      linkSync(join(place.own, 'state.json'), join(place.own, 'second'));
      expect(await start({})).toMatchObject({ code: 0, problem: NOT_LOOKED });
      rmSync(join(place.own, 'state.json'));
      symlinkSync('second', join(place.own, 'state.json'));
      expect(await start({})).toMatchObject({ code: 0, problem: NOT_LOOKED });
      expect(existsSync(join(place.own, LEFT_OVER))).toBe(true);
    });

    /** Another process that has the lock, and what it has done by the next time that this one asks. */
    const meanwhile = (code: string): string => `
import fcntl
flock, asked = fcntl.flock, []
def busy(*how):
    asked.append(how)
    if len(asked) == 1:
        raise BlockingIOError(errno.EWOULDBLOCK, 'made-up', 'marker')
    flock(*how)
def pause(_):
    ${code}
fcntl.flock = busy
launcher['time'].sleep = pause`;

    it('and says nothing when another process removes them at that moment', async () => {
      write(LEFT_OVER);
      const ended = await removeWith(meanwhile(`os.unlink('${LEFT_OVER}')`));
      expect(ended).toMatchObject({ code: 0, output: '', problem: '' });
    });

    it('and removes them itself when the other process ends without that', async () => {
      write(LEFT_OVER);
      const ended = await removeWith(meanwhile('pass'));
      expect(ended).toMatchObject({ code: 0, output: '', problem: removed(1) });
    });

    it('but none of somebody else', async () => {
      write(LEFT_OVER);
      expect(await removeWith('os.geteuid = lambda: 12345')).toMatchObject({
        code: 0,
        problem: '',
      });
      expect(existsSync(join(place.own, LEFT_OVER))).toBe(true);
    });
  });

  // Upstream closes them itself, and stops when it cannot. A job may change no permissions.
  describe('closes the folders in the folder of the job to others, as after a backup was put back', () => {
    /** The launcher's own function for it, in the folder of the job, with something else in its way. */
    const closeWith = (stand_in: string): Promise<Ended> => {
      const code = `
import errno, os, runpy, sys
launcher = runpy.run_path(sys.argv[1])
os.chdir(sys.argv[2])
${stand_in}
try:
    launcher['close_folders_inside']()
except launcher['NotSafe'] as problem:
    print(problem)`;
      const args = ['-I', '-S', '-B', '-c', code, LAUNCHER, place.own];
      return runToEnd(anyCommand(python, args), {});
    };
    const modeOf = (path: string): string => (lstatSync(path).mode & 0o7777).toString(8);
    const make = (path: string, mode: number): string => {
      mkdirSync(path);
      chmodSync(path, mode);
      return path;
    };

    it('and leaves none of them open in the job, which could not do it itself', async () => {
      const inside = make(join(place.own, 'inside'), 0o755);
      // Upstream does not leave a set-group-id bit either.
      const ofGroup = make(join(place.own, 'of-a-group'), 0o2700);
      const below = make(join(inside, 'below'), 0o755);
      const script = "import os\nprint(os.dup(0), os.dup(0))\nos.chmod('inside', 0o700)";
      const { output, problem } = await start({ script });
      expect(output).toBe('3 4\n');
      expect(problem).toContain('PermissionError');
      expect([inside, ofGroup, below].map(modeOf)).toEqual(['700', '700', '755']);
    });

    it('and changes no file, and nothing behind a link', async () => {
      const file = join(place.own, 'file');
      writeFileSync(file, 'made-up');
      chmodSync(file, 0o644);
      const folder = make(join(place.outside, 'elsewhere'), 0o755);
      const other = join(place.outside, 'other');
      writeFileSync(other, 'made-up');
      chmodSync(other, 0o644);
      symlinkSync(folder, join(place.own, 'link-to-folder'));
      symlinkSync(other, join(place.own, 'link-to-file'));
      symlinkSync(join(place.outside, 'none'), join(place.own, 'link-to-nothing'));
      const before = [place.outside, folder, other].map((path) => lstatSync(path).ctimeMs);
      const ended = await start({ script: "print('the job ran')" });
      // Without its note about a folder that it could not close.
      expect(ended).toMatchObject({ code: 0, problem: '' });
      expect([file, folder, other].map(modeOf)).toEqual(['644', '755', '644']);
      // Any change of a file or folder moves this time, also one that is taken back.
      const after = [place.outside, folder, other].map((path) => lstatSync(path).ctimeMs);
      expect(after).toEqual(before);
    });

    /** Upstream uses this folder. It closes no other one itself, and does not look at any. */
    const USED = 'outbox';
    const LEFT =
      "sandbox: a folder in the job's folder was left as it is, because the app may not change it\n";

    /** What the launcher does when nothing in the folder can be changed as the lines say. */
    const FAILURES: [what: string, stand_in: string, reason: string][] = [
      [
        "is somebody else's",
        'os.geteuid = lambda: 12345',
        "a folder in the job's folder belongs to another user\n",
      ],
      [
        "is somebody else's and closed",
        `
def refuse(*_, **__):
    raise OSError(errno.EACCES, 'made-up', 'marker')

os.open, os.geteuid = refuse, lambda: 12345`,
        "a folder in the job's folder belongs to another user\n",
      ],
      ...['EPERM', 'EROFS'].map((code): [string, string, string] => [
        `cannot be closed (${code})`,
        `
def refuse(*_):
    raise OSError(errno.${code}, 'made-up', 'marker')

os.fchmod = refuse`,
        `could not close the folders in the job's folder: ${code}\n`,
      ]),
      [
        'cannot be opened',
        `
def refuse(*_, **__):
    raise OSError(errno.EACCES, 'made-up', 'marker')

os.open = refuse`,
        "could not close the folders in the job's folder: EACCES\n",
      ],
    ];

    it.each(FAILURES)('or does not start when the one of upstream %s', async (_, how, reason) => {
      const inside = make(join(place.own, USED), 0o755);
      expect(await closeWith(how)).toMatchObject({ output: reason, problem: '' });
      expect(modeOf(inside)).toBe('755');
    });

    // Backup programs and storage devices make such folders by themselves, and upstream looks at none.
    it.each(FAILURES)('and says so, and goes on, when another one %s', async (_, how) => {
      const others = ['one', 'two'].map((name) => make(join(place.own, name), 0o755));
      expect(await closeWith(how)).toMatchObject({ output: '', problem: LEFT });
      expect(others.map(modeOf)).toEqual(['755', '755']);
    });

    it('and still closes the others when it has to leave one', async () => {
      const [one, two, three] = ['one', 'two', 'three'].map((name) =>
        make(join(place.own, name), 0o755),
      );
      const { problem } = await closeWith(`
really_change, changed = os.fchmod, []
def refuse_once(*all):
    changed.append(1)
    if len(changed) == 1:
        raise OSError(errno.EPERM, 'made-up')
    really_change(*all)
os.fchmod = refuse_once`);
      expect(problem).toBe(LEFT);
      expect([one, two, three].map((path) => modeOf(path ?? '')).sort()).toEqual([
        '700',
        '700',
        '755',
      ]);
    });

    it.each([USED, 'link'])(
      'and does not follow a link that takes the place of a folder in that moment: %s',
      async (name) => {
        const folder = make(join(place.outside, 'elsewhere'), 0o755);
        symlinkSync(folder, join(place.own, name));
        const { output, problem } = await closeWith(`
class LooksLikeAFolder:
    name = ${JSON.stringify(name)}
    is_dir = lambda self, **_: True

class Listing(list):
    __enter__ = lambda self: self
    __exit__ = lambda self, *_: None

os.scandir = lambda _: Listing([LooksLikeAFolder()])`);
        expect({ output, problem }).toEqual(
          name === USED
            ? {
                output: "could not close the folders in the job's folder: ENOTDIR\n",
                problem: '',
              }
            : { output: '', problem: LEFT },
        );
        expect(modeOf(folder)).toBe('755');
      },
    );

    // Root could close them. Then the job of one person would have changed what belongs to somebody else.
    it.skipIf(process.getuid?.() !== 0).each([
      [
        USED,
        SANDBOX_EXIT_CODES.notSafe,
        '',
        "sandbox: a folder in the job's folder belongs to another user\n",
      ],
      ['backup', 0, 'the job ran\n', LEFT],
    ])(
      'and changes no folder of somebody else, also when the app runs as root: %s',
      async (name, code, output, problem) => {
        const inside = make(join(place.own, name), 0o755);
        chownSync(inside, 12345, 12345);
        const ended = await start({ script: "print('the job ran')" });
        expect(ended).toEqual({ code, signal: null, output, problem });
        expect(modeOf(inside)).toBe('755');
        expect(lstatSync(inside).uid).toBe(12345);
      },
    );
  });

  it('is closed to other processes of the same user, and leaves no memory dump', async () => {
    const script = `
import ctypes, resource
PR_GET_DUMPABLE = 3
print(ctypes.CDLL(None).prctl(PR_GET_DUMPABLE, 0, 0, 0, 0), resource.getrlimit(resource.RLIMIT_CORE))`;
    expect((await start({ script, plain: true })).output).toMatch(/^1 /);
    expect((await start({ script })).output).toBe('0 (0, 0)\n');
  });

  it('makes no internet socket when it was given no port', async () => {
    const script = `
import socket
for family in (socket.AF_INET, socket.AF_INET6):
    try:
        socket.socket(family, socket.SOCK_DGRAM).close()
        print('made')
    except OSError:
        print('refused')`;
    // Some machines have no IPv6.
    expect((await start({ script })).output).toBe((await start({ script, plain: true })).output);
    expect((await start({ script })).output).toContain('made');
    expect((await start({ script, ports: [] })).output).toBe('refused\nrefused\n');
  });

  it('makes no internet socket of another type, whose ports would not be limited', async () => {
    // With another type the kernel can pick a protocol of its own, where it has a part for that.
    const script = `
import errno, socket
try:
    socket.socket(socket.AF_INET, socket.SOCK_SEQPACKET).close()
    print('made')
except OSError as error:
    print(errno.errorcode[error.errno])`;
    const plain = (await start({ script, plain: true })).output;
    expect(['made\n', 'ESOCKTNOSUPPORT\n']).toContain(plain);
    expect((await start({ script })).output).toBe('EAFNOSUPPORT\n');
  });

  it('gets "not implemented" for a system call that is newer than the reviewed list', async () => {
    const script = `
import ctypes, errno
library = ctypes.CDLL(None, use_errno=True)
print('done' if library.syscall(471) == 0 else errno.errorcode[ctypes.get_errno()])`;
    const kernel = { answers: [{ call: 'not reviewed yet', answer: 0 }] };
    expect((await start({ script, kernel, plain: true })).output).toBe('done\n');
    expect((await start({ script, kernel })).output).toBe('ENOSYS\n');
  });

  it.skipIf(process.arch !== 'x64')(
    'is ended when it makes a system call in the way of a 32-bit program',
    async () => {
      // mov eax, 20 (getpid); int 0x80; ret
      const script = `
import ctypes, mmap
print('before', flush=True)
code = mmap.mmap(-1, 4096, prot=mmap.PROT_READ | mmap.PROT_WRITE | mmap.PROT_EXEC)
code.write(b'\\xb8\\x14\\x00\\x00\\x00\\xcd\\x80\\xc3')
print(ctypes.CFUNCTYPE(ctypes.c_int)(ctypes.addressof(ctypes.c_char.from_buffer(code)))() > 0)`;
      // Not every machine allows this without the launcher, GitHub's during the tests among them.
      const plain = await start({ script, plain: true });
      expect(['before\nTrue\n', 'before\n']).toContain(plain.output);
      expect(await start({ script })).toMatchObject({ output: 'before\n', signal: 'SIGSYS' });
    },
  );

  it('is ended by a refused system call in the strict form, and can go on in the usual one', async () => {
    const script = `
import os
try:
    os.chmod('.', 0o700)
except PermissionError:
    pass
print('went on')`;
    expect(await start({ script })).toMatchObject({ code: 0, output: 'went on\n' });
    expect(await start({ script, strict: true })).toMatchObject({ signal: 'SIGSYS', output: '' });
  });

  // A job that Python tells about a refusal can put up with it. The strict form still ends it then.
  describe.each([
    ['a file', `open('/etc/passwd')`],
    ['a folder', `os.listdir('..')`],
    ['a file, in a thread', `in_thread(open, '/etc/passwd')`],
    ['a kind of socket', 'socket.socket(socket.AF_UNIX)'],
    ['a port', `socket.create_connection(('127.0.0.1', 1))`],
  ])('when it is refused %s', (what, attempt) => {
    const script = `
import os, socket, threading
def in_thread(function, *arguments):
    def run():
        try:
            function(*arguments)
        except OSError:
            pass
    thread = threading.Thread(target=run)
    thread.start()
    thread.join()
try:
    ${attempt}
except OSError:
    pass
print('went on')`;
    const needed = what === 'a port' ? 4 : what === 'a kind of socket' ? 0 : 1;

    it.skipIf(landlock < needed)('ends in the strict form, and says where', async () => {
      expect(await start({ script })).toMatchObject({ code: 0, output: 'went on\n', problem: '' });
      const ended = await start({ script, strict: true });
      expect(ended).toMatchObject({ signal: 'SIGSYS', output: '' });
      expect(ended.problem).toMatch(/^sandbox: refused in the strict form, at \w+\.py:\d+\n$/);
    });
  });

  it('goes on in the strict form after an error that has nothing to do with a limit', async () => {
    const script = `
try:
    open('missing')
except OSError:
    print('went on')`;
    expect(await start({ script, strict: true })).toMatchObject({ code: 0, output: 'went on\n' });
  });

  // Python then looks for the lines of the program that failed, also in files that a job may not read.
  it('says in the strict form too what went wrong when the job itself fails', async () => {
    const ended = await start({ script: "raise ValueError('made-up reason')", strict: true });
    expect(ended).toMatchObject({ code: 1, signal: null });
    expect(ended.problem).toMatch(/ValueError: made-up reason\n$/);
  });

  describe('and what keeps it from starting', () => {
    const script = 'print("the job ran")\nopen("mark", "w").close()';
    const { noSupport: NO_SUPPORT, notSafe: NOT_SAFE } = SANDBOX_EXIT_CODES;

    async function expectNotStarted(how: Start, code: number, reason: string): Promise<void> {
      const ended = await start({ script, ...how });
      expect(ended).toMatchObject({ code, signal: null, output: '' });
      expect(ended.problem).toMatch(/^sandbox: [^\n]+\n$/);
      expect(ended.problem).toContain(reason);
      // The path of a job's folder says whose it is.
      expect(ended.problem).not.toContain(place.own);
      expect(existsSync(join(place.own, 'mark'))).toBe(false);
    }

    it('starts when nothing is wrong, so what follows is not refused for another reason', async () => {
      expect(await start({ script })).toMatchObject({ code: 0, output: 'the job ran\n' });
      expect(existsSync(join(place.own, 'mark'))).toBe(true);
    });

    const PR_SET_PDEATHSIG = 1;
    const PR_SET_DUMPABLE = 4;
    const PR_GET_SECCOMP = 21;
    const PR_SET_SECCOMP = 22;
    const PR_SET_NO_NEW_PRIVS = 38;
    const PR_GET_NO_NEW_PRIVS = 39;
    const EPERM = 1;
    const EINVAL = 22;
    const EOPNOTSUPP = 95;
    const answer = (call: string, number: number, argument?: readonly [number, number]) => ({
      answers: [{ call, answer: number, ...(argument === undefined ? {} : { argument }) }],
    });

    it.each([
      ['has no Landlock', NO_LANDLOCK, 'not part of this kernel'],
      [
        'has Landlock switched off',
        answer('landlock_create_ruleset', EOPNOTSUPP),
        'switched off on this system',
      ],
    ])('says that the kernel %s, unless weaker protection was accepted', async (_, kernel, why) => {
      await expectNotStarted({ kernel, acceptWeaker: false }, NO_SUPPORT, why);
      expect(await start({ script, kernel, acceptWeaker: true })).toMatchObject({ code: 0 });
    });

    it.skipIf(landlock < 3)(
      'can be told that a Landlock without limits on ports is too old, and still uses it for files',
      async () => {
        const launcher = join(place.readable, 'launcher.py');
        const source = readFileSync(new URL('./launcher.py', import.meta.url), 'utf8');
        const stricter = source.replace(/^LOWEST_LANDLOCK = 1$/m, 'LOWEST_LANDLOCK = 4');
        expect(stricter).not.toBe(source);
        writeFileSync(launcher, stricter);
        const change = ({ program, args }: SandboxCommand) =>
          anyCommand(
            program,
            args.map((argument) => (argument.endsWith('/launcher.py') ? launcher : argument)),
          );
        const old = { kernel: { landlock: 3 }, change };
        await expectNotStarted({ ...old, acceptWeaker: false }, NO_SUPPORT, 'is too old');
        const list = `import os\ntry:\n    os.listdir('/')\nexcept PermissionError:\n    print('refused')`;
        const accepted = await start({ ...old, script: list, acceptWeaker: true });
        expect(accepted.output).toBe('refused\n');
      },
    );

    it('says that jobs need glibc, because another C library could not look up a name', async () => {
      const change = startAfter(`
import ctypes
class AnotherLibrary(ctypes.CDLL):
    def __getattr__(self, name):
        if name.startswith('gnu_'):
            raise AttributeError(name)
        return super().__getattr__(name)
ctypes.CDLL = AnotherLibrary`);
      await expectNotStarted({ change, acceptWeaker: true }, NO_SUPPORT, 'need glibc');
    });

    it.each([false, true])(
      'says that the kernel cannot filter system calls (weaker protection accepted: %s)',
      async (accepted) => {
        const kernel = answer('prctl', EINVAL, [0, PR_SET_SECCOMP]);
        const acceptWeaker = accepted || landlock === 0;
        await expectNotStarted({ kernel, acceptWeaker }, NO_SUPPORT, 'cannot filter system calls');
      },
    );

    it.each([
      ['a 32-bit system', `import ctypes\nctypes.CDLL(None).personality(8)`],
      ['another system than Linux', `import sys\nsys.platform = 'darwin'`],
    ])('says that jobs do not run on %s', async (_, before) => {
      const change = startAfter(before);
      await expectNotStarted({ change, acceptWeaker: true }, NO_SUPPORT, 'only on 64-bit Linux');
    });

    it.each([
      ['setsid', answer('setsid', EPERM)],
      ['capset', answer('capset', EPERM)],
      ['no_new_privs', answer('prctl', EINVAL, [0, PR_SET_NO_NEW_PRIVS])],
      ['dumpable', answer('prctl', EINVAL, [0, PR_SET_DUMPABLE])],
      ['end with the app', answer('prctl', EINVAL, [0, PR_SET_PDEATHSIG])],
    ])('stops when it cannot settle what it is (%s)', async (_, kernel) => {
      await expectNotStarted({ kernel }, NOT_SAFE, 'could not');
    });

    it.skipIf(landlock === 0).each([
      ['the description of the limits', { answers: [{ call: 'landlock_add_rule', answer: 22 }] }],
      ['the limits', { answers: [{ call: 'landlock_restrict_self', answer: 1 }] }],
    ])(
      'stops when the kernel does not accept %s, even with weaker protection',
      async (_, kernel) => {
        const why = 'could not limit files and ports';
        await expectNotStarted({ kernel, acceptWeaker: true }, NOT_SAFE, why);
      },
    );

    // The kernel refuses an option that it does not know, so an older one must not be asked.
    it.skipIf(landlock < 7)(
      'has the kernel keep what is refused out of the log of the system, where it can',
      async () => {
        const kernel = answer('landlock_restrict_self', EINVAL, [1, 1]);
        await expectNotStarted({ kernel }, NOT_SAFE, 'could not limit files and ports');
        const older = { ...kernel, landlock: 6 };
        expect(await start({ script, kernel: older })).toMatchObject({ code: 0 });
      },
    );

    // Here the kernel says "done" and does nothing.
    it.skipIf(landlock === 0)('notices limits on files that are not in force', async () => {
      const kernel = answer('landlock_restrict_self', 0);
      await expectNotStarted({ kernel }, NOT_SAFE, 'the limits do not hold');
    });

    it.each([
      ['a filter', answer('prctl', 0, [0, PR_SET_SECCOMP]), 'the limits do not hold'],
      ['a closed process', answer('prctl', 0, [0, PR_SET_DUMPABLE]), 'the limits do not hold'],
      ['a group of its own', answer('setsid', 0), 'still belongs to the program'],
      [
        'a tie to the app',
        answer('prctl', 0, [0, PR_SET_PDEATHSIG]),
        'would go on without the app',
      ],
      ['a loss of rights', answer('capget', 0), 'rights that it gave up'],
      [
        'a ban on new rights',
        answer('prctl', 0, [0, PR_GET_NO_NEW_PRIVS]),
        'rights that it gave up',
      ],
      [
        'a filter, by its own account,',
        answer('prctl', 0, [0, PR_GET_SECCOMP]),
        'rights that it gave up',
      ],
    ])('notices %s that is not in force', async (_, kernel, why) => {
      await expectNotStarted({ kernel }, NOT_SAFE, why);
    });

    it('refuses a folder that is missing, not private, a link, or not given in full', async () => {
      const at = (path: string) => ({ environment: { FDB_HOME: path } });
      const { own, outside } = place;
      await expectNotStarted(at(join(own, 'missing')), NOT_SAFE, 'ENOENT');
      await expectNotStarted(at(join(outside, 'file')), NOT_SAFE, 'ENOTDIR');
      await expectNotStarted(at(outside), NOT_SAFE, 'closed to all others');
      await expectNotStarted(at(''), NOT_SAFE, 'full path');
      await expectNotStarted(at('.'), NOT_SAFE, 'full path');
      symlinkSync(own, join(outside, 'link'));
      await expectNotStarted(at(join(outside, 'link')), NOT_SAFE, 'no link in it');
      chmodSync(own, 0o750);
      await expectNotStarted({}, NOT_SAFE, 'closed to all others');
    });

    it('refuses something to read that is missing, or overlaps with the folder of the job', async () => {
      const missing = 'is missing, or its path is not absolute';
      await expectNotStarted({ readable: [join(place.own, 'none')] }, NOT_SAFE, missing);
      await expectNotStarted({ readable: ['.'] }, NOT_SAFE, missing);
      const overlap = 'must lie apart';
      await expectNotStarted({ readable: [place.own] }, NOT_SAFE, overlap);
      const inside = join(place.own, 'inside');
      mkdirSync(inside);
      await expectNotStarted({ readable: [inside] }, NOT_SAFE, overlap);
      await expectNotStarted({ readable: [join(place.own, '..')] }, NOT_SAFE, overlap);
      await expectNotStarted({ readable: ['/'] }, NOT_SAFE, overlap);
    });

    it('refuses an environment variable that a job may not get', async () => {
      const environment = { SOMETHING_ELSE: 'made-up' };
      await expectNotStarted({ environment }, NOT_SAFE, 'an environment variable');
    });

    it('accepts every variable that a job may get', async () => {
      const environment = {
        ...buildJobEnvironment({
          home: place.own,
          mail: { FDB_SMTP_HOST: 'mail.example.org', FDB_SMTP_PASS: 'made-up' },
          inherited: { PATH: '/usr/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TZ: 'UTC' },
        }),
      };
      expect(await start({ script, environment })).toMatchObject({ code: 0 });
    });

    it('refuses to start with a Python that loads more than the standard library', async () => {
      for (const missing of ['-I', '-S']) {
        const change = ({ program, args }: SandboxCommand) =>
          anyCommand(
            program,
            args.filter((argument) => argument !== missing),
          );
        await expectNotStarted({ change }, NOT_SAFE, 'with -I and -S');
      }
    });

    it('refuses to start beside another thread, which would have no limits', async () => {
      const change = startAfter(
        'import threading, time\nthreading.Thread(target=time.sleep, args=(60,), daemon=True).start()',
      );
      await expectNotStarted({ change }, NOT_SAFE, 'more than one thread');
    });

    it('refuses a folder that belongs to another user', async () => {
      const change = startAfter('import os\nother = os.geteuid() + 1\nos.geteuid = lambda: other');
      await expectNotStarted({ change }, NOT_SAFE, 'must belong to its user');
    });

    it('refuses a terminal', async () => {
      const inTerminal =
        'import pty, subprocess, sys; sys.exit(subprocess.run(sys.argv[1:], stdin=pty.openpty()[1]).returncode)';
      const change = ({ program, args }: SandboxCommand) =>
        anyCommand(python, ['-I', '-c', inTerminal, program, ...args]);
      await expectNotStarted({ change }, NOT_SAFE, 'must not be a terminal');
    });

    it.each([
      ['no description', () => []],
      ['two descriptions', (job: string) => [job, job]],
      ['no JSON', () => ['{']],
      ['no object', () => ['[]']],
      ['a part missing', (job: string) => [job.replace('"ports"', '"port"')]],
      [
        'a part too many',
        (job: string) => [JSON.stringify({ more: 1, ...(JSON.parse(job) as object) })],
      ],
      ['a part of another type', (job: string) => [job.replace('false', '0')]],
      ['a port that is none', (job: string) => [job.replace('443', '0')]],
      ['a port that is yes or no', (job: string) => [job.replace('443', 'true')]],
      ['an unknown kind of job', (job: string) => [job.replace('"script"', '"program"')]],
      [
        'a path that is no text',
        (job: string) => [job.replace('"readable":["', '"readable":[1,"')],
      ],
    ])('refuses a description that is not valid: %s', async (_, describeJob) => {
      const change = ({ program, args }: SandboxCommand) =>
        anyCommand(program, [...args.slice(0, -1), ...describeJob(args.at(-1) ?? '')]);
      const reason = 'the description of the job is not valid';
      await expectNotStarted({ change }, NOT_SAFE, reason);
    });
  });
});

/**
 * Every call on the launcher's list of refused ones. It is written down a second time, so that a call
 * which gets lost there is noticed. The groups are the launcher's.
 */
const REFUSED_CALLS = `
  ptrace process_vm_readv process_vm_writev process_madvise process_mrelease pidfd_open pidfd_getfd
  kcmp get_robust_list move_pages migrate_pages perf_event_open syslog

  kill tkill rt_sigqueueinfo rt_tgsigqueueinfo pidfd_send_signal setpriority ioprio_set
  sched_setparam sched_setscheduler sched_setaffinity sched_setattr

  execve execveat fork vfork

  listns listmount statmount unshare setns mount umount2 pivot_root chroot open_tree open_tree_attr
  move_mount mount_setattr fsopen fsconfig fsmount fspick

  chmod fchmod fchmodat fchmodat2 chown fchown lchown fchownat setxattr lsetxattr fsetxattr
  setxattrat removexattr lremovexattr fremovexattr removexattrat file_setattr utime utimes futimesat
  utimensat

  truncate name_to_handle_at open_by_handle_at inotify_add_watch fanotify_init fanotify_mark

  link linkat symlink symlinkat mknod mknodat

  bind listen accept accept4 socketpair shmget shmat shmctl msgget msgsnd msgrcv msgctl semget semop
  semtimedop semctl mq_open mq_unlink

  io_uring_setup io_uring_enter io_uring_register bpf userfaultfd add_key request_key keyctl
`
  .trim()
  .split(/\s+/);
const LAUNCHER = fileURLToPath(new URL('./launcher.py', import.meta.url));
/** ARM does not have these. The C library uses newer ones there. */
const ONLY_ON_INTEL = `
  fork vfork chmod chown lchown utime utimes futimesat link symlink mknod
`
  .trim()
  .split(/\s+/);

describe.skipIf(machine === undefined)('[isolation-rule-5] the list of refused calls', () => {
  it('is complete, and the kernel refuses each of them', async () => {
    // The kernel gives ENOTNAM for none of these calls, so the answer can only come from the filter.
    // Without it, no call would do anything either: -1 is no valid argument for any of them.
    const script = `
import ctypes, errno, json, runpy, sys
launcher = runpy.run_path(sys.argv[1])
kernel = launcher['Kernel']()
kernel.call('prctl', launcher['PR_SET_NO_NEW_PRIVS'], 1, 0, 0, 0)
launcher['limit_calls'](kernel, [443], launcher['FAIL_WITH'] | errno.ENOTNAM)
def ask(number):
    if number is None:
        return 'not there'
    result = kernel.library.syscall(*map(ctypes.c_long, (number, -1, -1, -1, -1, -1, -1)))
    return errno.errorcode[ctypes.get_errno()] if result == -1 else 'done'
calls = {name: both for group in launcher['REFUSED'].values() for name, both in group.items()}
print(json.dumps({name: ask(both[kernel.column]) for name, both in calls.items()}))`;
    const command = anyCommand(python, ['-I', '-S', '-B', '-c', script, LAUNCHER]);
    const { output, problem } = await runToEnd(command, {});
    expect(problem).toBe('');
    const missing = (name: string) => process.arch !== 'x64' && ONLY_ON_INTEL.includes(name);
    expect(JSON.parse(output)).toEqual(
      Object.fromEntries(
        REFUSED_CALLS.map((name) => [name, missing(name) ? 'not there' : 'ENOTNAM']),
      ),
    );
  });
});

/**
 * A second copy of the launcher's list, on purpose. No machine has all of these, so the tests on one
 * machine would not notice when a path is lost that another system needs. For example, OpenSSL on
 * Fedora takes what it accepts as secure from `/usr/share/crypto-policies`.
 */
const SYSTEM_FILES = `
  /lib /lib64 /usr/lib /usr/lib64 /usr/local/lib /etc/ld.so.cache
  /etc/ssl/certs /etc/ssl/cert.pem /etc/ssl/openssl.cnf
  /etc/pki/ca-trust/extracted /etc/pki/tls/cert.pem /etc/pki/tls/certs /etc/pki/tls/openssl.cnf
  /etc/crypto-policies /usr/share/crypto-policies
  /usr/share/ca-certificates /usr/local/share/ca-certificates
  /etc/gai.conf /etc/host.conf /etc/hosts /etc/nsswitch.conf /etc/resolv.conf /etc/services
  /etc/localtime /usr/share/zoneinfo /etc/mime.types /dev/urandom`
  .trim()
  .split(/\s+/);

describe.skipIf(machine === undefined)(
  '[isolation-rule-5] what a job may read of the system',
  () => {
    it('is what is listed here, no less and no more', async () => {
      const source =
        "import json, runpy, sys; print(json.dumps(runpy.run_path(sys.argv[1])['SYSTEM_FILES']))";
      const { output } = await runToEnd(
        anyCommand(python, ['-I', '-S', '-B', '-c', source, LAUNCHER]),
        {},
      );
      expect(JSON.parse(output)).toEqual(SYSTEM_FILES);
    });
  },
);

describe.skipIf(machine === undefined)('[failure-contract] the names of errors', () => {
  it('that Python has for this system are all known to the app', async () => {
    const source = 'import errno, json; print(json.dumps(list(errno.errorcode.values())))';
    const { output } = await runToEnd(anyCommand(python, ['-I', '-S', '-B', '-c', source]), {});
    const names = JSON.parse(output) as string[];
    expect(names.length).toBeGreaterThan(100);
    const lost = names.filter((name) => {
      const sentence = `sandbox: could not limit files and ports: ${name}\n`;
      return !sandboxRefusal(SANDBOX_EXIT_CODES.notSafe, sentence)?.reason.endsWith(name);
    });
    expect(lost).toEqual([]);
  });
});

describe.skipIf(machine === undefined)('[isolation-rule-5] the numbers of the system calls', () => {
  // The kernel's own lists, which come with the headers for the C language. The second is for ARM and
  // is the same on every machine.
  const lists = {
    intel: ['/usr/include/x86_64-linux-gnu/asm/unistd_64.h', '/usr/include/asm/unistd_64.h'],
    arm: ['/usr/include/asm-generic/unistd.h'],
  };
  const find = (paths: readonly string[]) => paths.find((path) => existsSync(path));
  const inCi = process.env['GITHUB_ACTIONS'] === 'true';

  it.each([
    ['intel', 0],
    ['arm', 1],
  ] as const)('are the ones of the kernel for %s', async (processor, column) => {
    const path = find(lists[processor]);
    if (path === undefined && !inCi) return;
    const numbers = new Map(
      [...readFileSync(path ?? '', 'utf8').matchAll(/^#define __NR(?:3264)?_(\w+)\s+(\d+)/gm)].map(
        ([, name = '', number]) => [name, Number(number)],
      ),
    );
    const launcher = new URL('./launcher.py', import.meta.url).pathname;
    const print = `import json, runpy, sys
launcher = runpy.run_path(sys.argv[1])
print(json.dumps([launcher['CALLS'], *launcher['REFUSED'].values()]))`;
    const command = anyCommand(python, ['-I', '-S', '-B', '-c', print, launcher]);
    const { output } = await runToEnd(command, {});
    const groups = JSON.parse(output) as Record<string, (number | null)[]>[];
    // Headers older than a call do not know it.
    const known = groups
      .flatMap((group) => Object.entries(group))
      .map(([name, both]) => ({ name, ours: both[column] ?? undefined, kernel: numbers.get(name) }))
      .filter(({ ours, kernel }) => kernel !== undefined || ours === undefined);
    expect(known.length).toBeGreaterThan(90);
    expect(known.filter(({ ours, kernel }) => ours !== kernel)).toEqual([]);
  });
});
