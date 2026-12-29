import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(
  new URL('../../../.github/scripts/without-network.sh', import.meta.url),
);

// What each tool does in a place that is cut off. Every case below changes one of them.
const CUT_OFF = {
  ip: 'case "$*" in *address*) echo "1: lo inet 127.0.0.1/8 scope host lo";; esac',
  curl: 'exit 6',
  readlink: 'echo $$',
  find: '',
  id: 'exec /usr/bin/id "$@"',
};

// Really searches, but only /dev: a search of the whole disk can take a minute. Shared memory is a file
// system of its own inside /dev, so a search that kept to one file system would miss it here too.
const SEARCH_DEV =
  '[ "$1" = / ] || { echo "searched only $*"; exit; }\nshift\nexec /usr/bin/find /dev "$@"';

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
        [...within, 'bash', SCRIPT, '--inside', 'true', 'echo', 'the command ran'],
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
      ['there is a socket file', { find: 'echo /run/some.sock' }, 'socket files: /run/some.sock'],
      ['socket files cannot be looked for', { find: 'exit 1' }, 'could not look for socket files'],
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
      expect(stderr).toContain('add the folder to "hidden" in this script');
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
