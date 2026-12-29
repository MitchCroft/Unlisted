import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT = fileURLToPath(
  new URL('../../../.github/scripts/without-network.sh', import.meta.url),
);

// What each tool does in a place that is cut off. Every case below changes one of them.
const CUT_OFF = {
  ip: 'case "$*" in *address*) echo "1: lo inet 127.0.0.1/8 scope host lo";; esac',
  curl: 'exit 6',
  python3: 'echo refused',
  readlink: 'case "$*" in */ns/ipc) echo "ipc:[2]";; *) echo $$;; esac',
  stat: 'echo device 12; echo device 12',
  find: '',
  id: 'exec /usr/bin/id "$@"',
};

// What the script notes about the machine's own memory before it cuts the command off.
const MEMORY_OUTSIDE = 'ipc:[1]\ndevice 5\ndevice 6';

// Really searches, but only /dev: a search of the whole disk can take a minute. Shared memory is a file
// system of its own inside /dev, so a search that kept to one file system would miss it here too.
const SEARCH_DEV =
  '[ "$1" = / ] || { echo "searched only $*"; exit; }\nshift\nexec /usr/bin/find /dev "$@"';

// Really searches for what can be changed, but only one folder, and by a name that is not expected.
const searchForChangeable = (folder: string) =>
  `case "$*" in *-writable*) shift; exec /usr/bin/find ${folder} "$@";; esac`;

// Runs the script's own Python, but first changes what Python sees. In CI these tests already run cut
// off, and on another machine they do not, so without this the answer would depend on the machine.
const pythonAfter = (change: string) =>
  `{ cat <<'END'\nimport ctypes, errno, os, socket\n${change}\nEND\ncat; } | /usr/bin/python3 -I -`;

// Runs only the part of the script that checks, with stand-ins for its tools: cutting a process off
// needs sudo. That the whole script works is shown by the CI log.
describe.skipIf(process.platform !== 'linux')(
  '[contract-tests] checks in without-network.sh',
  () => {
    let directory: string;
    let sharedMemory: string;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'unlisted-tools-'));
      sharedMemory = mkdtempSync('/dev/shm/unlisted-test-');
    });

    afterEach(() => {
      rmSync(directory, { recursive: true });
      rmSync(sharedMemory, { recursive: true });
    });

    function check(
      tools: Partial<typeof CUT_OFF>,
      { githubActions = 'true', within = [] as string[] } = {},
    ) {
      for (const [name, body] of Object.entries({ ...CUT_OFF, ...tools })) {
        const path = join(directory, name);
        writeFileSync(path, `#!/bin/sh\n${body}\n`);
        chmodSync(path, 0o755);
      }
      const { status, stdout, stderr } = spawnSync(
        'env',
        [...within, 'bash', SCRIPT, '--inside', 'true', MEMORY_OUTSIDE, 'echo', 'the command ran'],
        {
          encoding: 'utf8',
          env: {
            PATH: `${directory}${delimiter}/usr/bin:/bin`,
            HOME: directory,
            GITHUB_ACTIONS: githubActions,
          },
        },
      );
      return { status, stdout, stderr };
    }

    it.each<[string, Partial<typeof CUT_OFF>, string]>([
      [
        'another interface is up',
        { ip: 'echo "2: eth0 inet 192.0.2.7/24"' },
        'besides loopback: eth0',
      ],
      ['loopback is not up', { ip: '' }, 'loopback is not up'],
      ['interfaces cannot be listed', { ip: 'exit 1' }, 'could not list the network interfaces'],
      [
        'a route leads out',
        {
          ip: `${CUT_OFF.ip}\ncase "$*" in "route show") echo "default via 192.0.2.7 dev eth0";; esac`,
        },
        'a route leads out: default',
      ],
      [
        'IPv4 routes cannot be listed',
        { ip: `${CUT_OFF.ip}\ncase "$*" in "route show") exit 1;; esac` },
        'could not list the routes',
      ],
      [
        'IPv6 routes cannot be listed',
        { ip: `${CUT_OFF.ip}\ncase "$*" in "-6 route show") exit 1;; esac` },
        'could not list the routes',
      ],
      ['a machine outside answers', { curl: 'exit 0' }, 'pypi.org can be reached'],
      ['a connection only times out', { curl: 'exit 28' }, 'curl ended with 28'],
      ['curl cannot run', { curl: 'exit 127' }, 'curl ended with 127'],
      [
        '/proc belongs to the processes outside',
        { readlink: 'echo 4123' },
        '/proc shows processes outside',
      ],
      [
        '/proc cannot be read',
        { readlink: 'exit 1' },
        'could not tell whose processes /proc shows',
      ],
      [
        '/proc gives an empty answer',
        { readlink: '' },
        'could not tell whose processes /proc shows',
      ],
      [
        'it cannot be told which system calls are refused',
        { python3: 'echo refused; exit 1' },
        'could not tell which sockets can be made',
      ],
      [
        'nothing says that the system calls are refused',
        { python3: '' },
        'could not tell which sockets can be made',
      ],
      [
        'it shares the IPC of the machine',
        { readlink: 'case "$*" in */ns/ipc) echo "ipc:[1]";; *) echo $$;; esac' },
        "shared memory or /dev is the machine's own: ipc:[1]",
      ],
      [
        "/dev is the machine's own",
        { stat: 'echo device 5; echo device 12' },
        "shared memory or /dev is the machine's own: device 5",
      ],
      [
        "/dev/shm is the machine's own",
        { stat: 'echo device 12; echo device 6' },
        "shared memory or /dev is the machine's own: device 6",
      ],
      [
        'shared memory cannot be looked at',
        { stat: 'echo device 12; echo device 12; exit 1' },
        'could not tell whose shared memory this is',
      ],
      [
        'shared memory gives an empty answer',
        { stat: '' },
        'could not tell whose shared memory this is',
      ],
      ['there is a socket file', { find: 'echo /run/some.sock' }, 'or devices: /run/some.sock'],
      ['socket files cannot be looked for', { find: 'exit 1' }, 'could not look for socket files'],
      [
        'a place outside the expected ones can be changed',
        { find: 'case "$*" in *-writable*) echo /sys/fs/cgroup/some.max;; esac' },
        'the command can change more than it should: /sys/fs/cgroup/some.max',
      ],
      [
        'it cannot be told what can be changed',
        { find: 'case "$*" in *-writable*) exit 1;; esac' },
        'could not look for what the command can change',
      ],
    ])('stops before the command when %s', (_name, tools, message) => {
      const { status, stdout, stderr } = check(tools);
      expect(stderr).toContain(message);
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    it('stops when the process has its own numbers but /proc was not mounted again', () => {
      const { status, stdout, stderr } = check(
        { readlink: 'exec /usr/bin/readlink "$@"' },
        { within: ['unshare', '--user', '--pid', '--fork'] },
      );
      expect(stderr).toBe('without-network.sh: /proc shows processes outside\n');
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    // The machine code for the 32-bit call is for this kind of processor, the one GitHub's machines have.
    it.skipIf(process.arch !== 'x64').each<[string, string, string]>([
      [
        'a socket of another family can be made',
        'made = socket.socket\nsocket.socket = lambda family, kind: made(socket.AF_UNIX if family == 40 else family, kind)',
        'make a socket of family 40',
      ],
      [
        'a socket of another family is refused only for its type',
        'made = socket.socket\ndef refuse(family, kind):\n  if family == 40: raise OSError(errno.ESOCKTNOSUPPORT, "")\n  return made(family, kind)\nsocket.socket = refuse',
        'make a socket of family 40',
      ],
      [
        'io_uring, which can make sockets unseen, is available',
        'class Library:\n  def syscall(self, *call):\n    ctypes.set_errno(errno.EINVAL)\n    return -1\nctypes.CDLL = lambda *_, **__: Library()',
        'use io_uring',
      ],
      [
        'system calls of another kind, which the limits do not cover, are available',
        'os.waitpid = lambda *_: (0, 0)',
        'make 32-bit system calls, make x32 system calls',
      ],
      [
        'the key store of the kernel, which belongs to the user and not to a namespace, is available',
        'class Library:\n  def syscall(self, *call):\n    ctypes.set_errno(errno.EFAULT)\n    return -1\nctypes.CDLL = lambda *_, **__: Library()',
        'use add_key, use request_key, use keyctl',
      ],
    ])('stops when %s', (_name, change, message) => {
      const { status, stdout, stderr } = check({ python3: pythonAfter(change) });
      expect(stderr).toContain('the command can still ');
      expect(stderr).toContain(message);
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    it('stops on a processor for which the check of system calls was not written', () => {
      const { status, stdout, stderr } = check({
        python3: pythonAfter('import platform\nplatform.machine = lambda: "aarch64"'),
      });
      expect(stderr).toContain('written for x86-64 only');
      expect(stderr).toContain('could not tell which sockets can be made');
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    it('stops when a file or a folder that is not expected can really be changed', () => {
      const folder = `/proc/self/root${sharedMemory}`;
      writeFileSync(join(sharedMemory, 'some.max'), '');
      const { status, stdout, stderr } = check({ find: searchForChangeable(folder) });
      expect(stderr).toContain(`the command can change more than it should: ${folder}\n`);
      expect(status).toBe(1);
      expect(stdout).toBe('');

      const file = check({ find: searchForChangeable(`${folder}/some.max`) });
      expect(file.stderr).toContain(`more than it should: ${folder}/some.max\n`);
      expect(file.status).toBe(1);
    });

    it('accepts that shared memory of its own can be changed', () => {
      writeFileSync(join(sharedMemory, 'some.file'), '');
      const { stderr } = check({ find: searchForChangeable(sharedMemory) });
      expect(stderr).not.toContain('more than it should');
      expect(stderr).toMatch(/could gain rights|has rights of its own|can be changed/);
    });

    it('stops when there is a named pipe in shared memory', () => {
      const pipe = join(sharedMemory, 'some.pipe');
      expect(spawnSync('mkfifo', [pipe]).status).toBe(0);
      const { status, stdout, stderr } = check({ find: SEARCH_DEV });
      expect(stderr).toContain(`${pipe} (a named pipe)\n`);
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    // Only root can make a device, so this looks at /dev by another name, which is not on the short list.
    it('stops when there is a device outside the short list', () => {
      const { status, stdout, stderr } = check({
        find: 'shift\nexec /usr/bin/find /proc/self/root/dev "$@"',
      });
      expect(stderr).toContain('/proc/self/root/dev/null (a device)\n');
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    it('accepts the devices on the short list', () => {
      const { stderr } = check({ find: SEARCH_DEV });
      expect(stderr).not.toMatch(/^(.*: )?\/dev\/(null|zero|full|random|urandom|tty) /m);
    });

    it('stops when there is a socket file in shared memory', async () => {
      const socket = join(sharedMemory, 'some.sock');
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(socket, resolve));
      try {
        const { status, stdout, stderr } = check({ find: SEARCH_DEV });
        expect(stderr).toContain(`${socket} (a socket file)\n`);
        expect(status).toBe(1);
        expect(stdout).toBe('');
      } finally {
        server.close();
      }
    });

    // Root can list every folder, so there is nothing to find for it.
    it.skipIf(process.getuid?.() === 0).each<[string, number, Partial<typeof CUT_OFF>]>([
      // The test cannot make a folder of someone else's, so the script is told that the user is another.
      ["is someone else's and can be entered but not listed", 0o111, { id: 'echo 1' }],
      ['is closed, but by the user, who can open it', 0o000, {}],
    ])('stops when a folder that %s could hide a socket file', (_name, mode, tools) => {
      const folder = join(sharedMemory, 'closed');
      mkdirSync(folder);
      chmodSync(folder, mode);
      const { status, stdout, stderr } = check({ find: SEARCH_DEV, ...tools });
      chmodSync(folder, 0o700);
      expect(stderr).toContain(`${folder} (a folder that cannot be searched)\n`);
      expect(stderr).toContain('add its folder to "hidden" in this script');
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    it('stops when the environment was lost on the way', () => {
      expect(check({}, { githubActions: '' })).toMatchObject({
        status: 1,
        stdout: '',
        stderr: 'without-network.sh: the environment was not passed on\n',
      });
    });

    it('stops when every tool is content but the process itself is not cut off', () => {
      const { status, stdout, stderr } = check({});
      expect(stderr).toMatch(/could gain rights|has rights of its own|can be changed/);
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });
  },
);

// Runs only the part of the script that asks systemd for the run. A stand-in for sudo notes what it is
// asked and starts nothing: never let a test start a real systemd, which can run boot-time clean-up.
describe.skipIf(process.platform !== 'linux')(
  '[contract-tests] what without-network.sh asks of systemd',
  () => {
    let directory: string;
    let asked: string;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'unlisted-sudo-'));
      asked = join(directory, 'asked');
    });

    afterEach(() => {
      rmSync(directory, { recursive: true });
    });

    function start(systemdRun: string) {
      const path = join(directory, 'sudo');
      writeFileSync(
        path,
        `#!/bin/sh
case "$*" in
  *systemd-run*) cat > /dev/null; printf '%s\\n' "$@" > ${asked}; ${systemdRun};;
  *) echo "$*" >> ${asked}.stop; [ ! -e ${asked}.pid ] || kill "$(cat ${asked}.pid)";;
esac
`,
      );
      chmodSync(path, 0o755);
      return spawn('bash', [SCRIPT, 'echo', 'the command'], {
        stdio: 'ignore',
        env: { PATH: `${directory}${delimiter}/usr/bin:/bin`, HOME: directory },
      });
    }

    const unit = () => /^--unit=(.+)$/m.exec(readFileSync(asked, 'utf8'))?.[1];
    const stopped = () => readFileSync(`${asked}.stop`, 'utf8');

    it('starts no other unit, has a time limit and refuses the key store', async () => {
      const [status] = (await once(start('exit 0'), 'exit')) as [number];
      expect(status).toBe(0);
      const options = readFileSync(asked, 'utf8').split('\n');
      expect(options).toContain('--property=DefaultDependencies=no');
      expect(options).toContain('--property=RuntimeMaxSec=30min');
      expect(options).toContain('--property=KillSignal=SIGKILL');
      const refused = options.find((option) => option.startsWith('--property=SystemCallFilter=~'));
      expect(refused?.split(/[ ~]/)).toEqual(
        expect.arrayContaining(['add_key', 'request_key', 'keyctl', 'io_uring_setup']),
      );
    });

    it('stops the run when systemd-run ends early, and passes its status on', async () => {
      const [status] = (await once(start('exit 7'), 'exit')) as [number];
      expect(status).toBe(7);
      expect(unit()).toBeTruthy();
      expect(stopped()).toBe(`--non-interactive systemctl stop ${unit() ?? ''}\n`);
    });

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
      'stops the run at once when the script gets %s',
      async (signal) => {
        const script = start(`echo $$ > ${asked}.pid; exec sleep 30`);
        const exit = once(script, 'exit');
        await vi.waitFor(() => {
          expect(existsSync(`${asked}.pid`)).toBe(true);
        }, 5000);
        script.kill(signal);
        const [status] = (await exit) as [number];
        expect(status).toBe(1);
        expect(stopped()).toBe(`--non-interactive systemctl stop ${unit() ?? ''}\n`);
      },
    );
  },
);
