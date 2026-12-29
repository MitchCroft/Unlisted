import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  find: '',
};

// Runs only the part of the script that checks, with stand-ins for its tools: cutting a process off
// needs sudo. That the whole script works is shown by the CI log.
describe.skipIf(process.platform !== 'linux')(
  '[contract-tests] checks in without-network.sh',
  () => {
    let directory: string;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'unlisted-tools-'));
    });

    afterEach(() => {
      rmSync(directory, { recursive: true });
    });

    function check(tools: Partial<typeof CUT_OFF>, githubActions = 'true') {
      for (const [name, body] of Object.entries({ ...CUT_OFF, ...tools })) {
        const path = join(directory, name);
        writeFileSync(path, `#!/bin/sh\n${body}\n`);
        chmodSync(path, 0o755);
      }
      const { status, stdout, stderr } = spawnSync(
        'bash',
        [SCRIPT, '--inside', 'true', 'echo', 'the command ran'],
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
      ['there is a socket file', { find: 'echo /run/some.sock' }, 'socket files: /run/some.sock'],
      ['socket files cannot be looked for', { find: 'exit 1' }, 'could not look for socket files'],
    ])('stops before the command when %s', (_name, tools, message) => {
      const { status, stdout, stderr } = check(tools);
      expect(stderr).toContain(message);
      expect(status).toBe(1);
      expect(stdout).toBe('');
    });

    it('stops when the environment was lost on the way', () => {
      expect(check({}, '')).toMatchObject({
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
