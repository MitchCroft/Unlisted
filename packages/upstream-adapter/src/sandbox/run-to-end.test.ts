import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StopSignal } from '@unlisted/core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { anyCommand } from './any-command.test-helper.js';
import { runToEnd, type Ended, type RunOptions } from './run-to-end.js';

// Through run-script.test.ts, the rest of it is tried with the launcher.
describe('[subprocess-only-in-adapter] a command that is run to its end', () => {
  const run = (code: string, more: Partial<RunOptions> = {}): Promise<Ended> =>
    runToEnd(anyCommand(process.execPath, ['-e', code]), {
      folder: tmpdir(),
      environment: {},
      timeoutMs: 20_000,
      ...more,
    });

  it.each([
    ['takes too long', 'time', 'setInterval(() => 0, 1_000)', { timeoutMs: 500 }],
    ['prints too much', 'output', "setInterval(() => console.log('x'), 0)", { mostOutput: 100 }],
    [
      'writes too many errors',
      'output',
      "setInterval(() => console.error('x'), 0)",
      { mostOutput: 100 },
    ],
  ] as const)('is killed when it %s, and says so', async (_, killedFor, code, more) => {
    expect(await run(code, more)).toMatchObject({ code: null, signal: 'SIGKILL', killedFor });
  });

  it('is killed when it is told to stop, also when that was before it began', async () => {
    const late = new AbortController();
    setTimeout(() => {
      late.abort();
    }, 500);
    for (const { signal: stop } of [late, late]) {
      expect(await run('setInterval(() => 0, 1_000)', { stop })).toMatchObject({
        signal: 'SIGKILL',
        killedFor: 'stop',
      });
    }
  });

  const newFolder = (): string => {
    const folder = mkdtempSync(join(tmpdir(), 'unlisted-run-'));
    onTestFinished(() => {
      rmSync(folder, { recursive: true });
    });
    return folder;
  };
  const script = (
    code: string,
    more: Partial<RunOptions>,
    folder = newFolder(),
  ): Promise<Ended> => {
    const program = join(folder, 'stand-in');
    writeFileSync(program, `#!/bin/sh\n${code}\n`, { mode: 0o755 });
    return runToEnd(anyCommand(program, []), {
      folder,
      environment: {},
      timeoutMs: 20_000,
      ...more,
    });
  };

  it.each(['time', 'stop'] as const)(
    'loses nothing of a program that ended before the app was told to kill it for "%s", because the app was busy',
    async (why) => {
      const controller = new AbortController();
      const more = why === 'time' ? { timeoutMs: 200 } : { stop: controller.signal };
      if (why === 'stop')
        setTimeout(() => {
          controller.abort();
        }, 200);
      const folder = newFolder();
      const ended = script(
        'echo an answer; echo a reason >&2; : > has-ended; exit 3',
        more,
        folder,
      );
      // Nothing else happens in the app meanwhile. The program gets half a second for its last step.
      const nothing = new Int32Array(new SharedArrayBuffer(4));
      const began = performance.now();
      while (!existsSync(join(folder, 'has-ended')) && performance.now() - began < 15_000) {
        Atomics.wait(nothing, 0, 0, 20);
      }
      Atomics.wait(nothing, 0, 0, 500);
      expect(await ended).toMatchObject({
        code: 3,
        signal: null,
        output: 'an answer\n',
        problem: 'a reason\n',
      });
    },
    30_000,
  );

  // To kill a program does not end those that it has started, and they have the same outputs.
  describe('when it has started another program', () => {
    it.each([1, 2])('reads no more than the limit from that one, at output %i', async (to) => {
      // It ends after 50 MB, so that a failure of this test does not fill the memory.
      const writes = `head -c 50000000 /dev/zero >&${String(to)} & exec sleep 60`;
      const { output, problem, killedFor } = await script(writes, { mostOutput: 1_000 });
      expect(killedFor).toBe('output');
      // Node reads up to 2 MB from a pipe that stays full before it closes it: 32 times 64 KB.
      expect(output.length + problem.length).toBeLessThan(3_000_000);
    });

    it.each(['time', 'stop'] as const)(
      'does not wait for that one when it is killed for "%s"',
      { timeout: 30_000 },
      async (why) => {
        const began = performance.now();
        const more = why === 'time' ? { timeoutMs: 500 } : { stop: AbortSignal.timeout(500) };
        const ended = await script('sleep 20 & exec sleep 60', more);
        expect(ended).toMatchObject({ signal: 'SIGKILL', killedFor: why });
        expect(performance.now() - began).toBeLessThan(15_000);
      },
    );
  });

  it('waits for nothing once the command has ended', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expect(await run('')).toMatchObject({ code: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says of no other end that it was killed, and listens to nothing afterwards', async () => {
    let listeners = 0;
    const stop: StopSignal = {
      aborted: false,
      addEventListener: () => (listeners += 1),
      removeEventListener: () => (listeners -= 1),
    };
    const ended = await run("console.log('x'.repeat(100))", { stop, mostOutput: 101 });
    expect(ended).toMatchObject({ code: 0, output: `${'x'.repeat(100)}\n` });
    expect(ended).not.toHaveProperty('killedFor');
    await expect(
      runToEnd(anyCommand('/nowhere/program', []), {
        folder: tmpdir(),
        environment: {},
        timeoutMs: 20_000,
        stop,
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(listeners).toBe(0);
  });

  it('starts in the folder that it is given, and gets no other variables', async (test) => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-run-')));
    test.onTestFinished(() => {
      rmSync(folder, { recursive: true });
    });
    const print =
      'console.log(JSON.stringify([process.cwd(), process.env.GIVEN, process.env.HOME]))';
    const command = anyCommand(process.execPath, ['-e', print]);
    const environment = { GIVEN: 'made-up' };
    const ended = await runToEnd(command, { folder, environment, timeoutMs: 20_000 });
    expect(ended).toMatchObject({ code: 0, signal: null, problem: '' });
    expect(JSON.parse(ended.output)).toEqual([folder, 'made-up', null]);
  });
});
