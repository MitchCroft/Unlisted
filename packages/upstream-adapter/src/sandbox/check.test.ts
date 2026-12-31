import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { anyCommand } from './any-command.test-helper.js';
import { checkSandbox } from './check.js';
import { sandboxOnThisMachine } from './sandbox-for-tests.test-helper.js';
import { onOtherKernel, Workplace, type OtherKernel } from './sandbox-runs.test-helper.js';

const machine = await sandboxOnThisMachine();
const python = machine?.python ?? '';
const landlock = machine?.landlock ?? 0;

/** Every test starts programs, which can take a while on a busy machine. */
const SLOW = { timeout: 30_000 };

describe.skipIf(machine === undefined)('[isolation-rule-5] the check of the sandbox', SLOW, () => {
  let place: Workplace;

  beforeEach(() => {
    place = new Workplace();
  });
  afterEach(() => {
    place.remove();
  });

  /** A program that starts Python on what looks like another kernel. */
  function pythonOn(kernel: OtherKernel): string {
    const { program, args } = onOtherKernel(python, kernel, anyCommand(python, []));
    return standIn(
      `os.execv(${JSON.stringify(program)}, ${JSON.stringify([program, ...args])} + sys.argv[1:])`,
    );
  }

  /** A program that is started in the place of Python. */
  function standIn(line: string): string {
    const path = join(place.outside, 'program');
    writeFileSync(path, `#!${python} -IS\nimport os, sys\n${line}\n`);
    chmodSync(path, 0o700);
    return path;
  }

  const answer = (number: number): OtherKernel => ({
    answers: [{ call: 'landlock_create_ruleset', answer: number }],
  });
  const NOT_IN_KERNEL = answer(38);
  const NOT_IN_FORCE: OtherKernel = { answers: [{ call: 'landlock_restrict_self', answer: 0 }] };

  it.skipIf(landlock === 0).each([false, true])(
    'says which limits hold on this machine (weaker protection accepted: %s)',
    async (acceptWeaker) => {
      const [ports, udp] = [landlock >= 4, landlock >= 10];
      const expected = { outcome: 'limited', files: true, ports, udp, landlock };
      expect(await checkSandbox({ python, acceptWeaker })).toEqual(expected);
    },
  );

  it.skipIf(landlock < 3).each([
    [3, false],
    [4, true],
  ])('says for version %i of Landlock whether ports are limited: %s', async (version, ports) => {
    const kernel = { landlock: Math.min(version, landlock) };
    const found = await checkSandbox({ python: pythonOn(kernel), acceptWeaker: false });
    expect(found).toMatchObject({ outcome: 'limited', files: true, ports, udp: false });
  });

  it('says what the system lacks, and that files are not limited once that is accepted', async () => {
    const other = pythonOn(NOT_IN_KERNEL);
    expect(await checkSandbox({ python: other, acceptWeaker: false })).toEqual({
      outcome: 'no-support',
      reason: 'Landlock, which limits files, is not part of this kernel',
    });
    expect(await checkSandbox({ python: other, acceptWeaker: true })).toEqual({
      outcome: 'limited',
      files: false,
      ports: false,
      udp: false,
      landlock: 0,
    });
  });

  it.skipIf(landlock === 0)(
    'fails when the limits do not hold, even if weaker is accepted',
    async () => {
      const found = await checkSandbox({ python: pythonOn(NOT_IN_FORCE), acceptWeaker: true });
      expect(found).toMatchObject({ outcome: 'failed' });
      expect(found).toHaveProperty('reason', expect.stringContaining('the limits do not hold'));
    },
  );

  it.each([
    ['ends well and says nothing', 'pass', 'an unexpected answer'],
    ['gives an answer of another shape', `print('{"files": 1}')`, 'an unexpected answer'],
    [
      'says nothing about UDP',
      `print('{"files": true, "ports": true, "landlock": 7}')`,
      'an unexpected answer',
    ],
    ['ends without a reason', 'os._exit(100)', 'ended without saying why'],
    ['is stopped', 'os.kill(os.getpid(), 9)', 'ended without saying why'],
    [
      'cannot open the launcher',
      `print("python3: can't open file '/app/launcher.py': [Errno 2] No such file or directory", file=sys.stderr); sys.exit(2)`,
      'Python could not open the launcher, which is a part of Unlisted',
    ],
  ])('fails when Python %s', async (_, line, reason) => {
    const found = await checkSandbox({ python: standIn(line), acceptWeaker: true });
    expect(found).toHaveProperty('outcome', 'failed');
    expect(found).toHaveProperty('reason', expect.stringContaining(reason));
  });

  describe('does not wait for a program that it cannot stop, because another one started it', () => {
    let note: string;
    let python: string;

    // Such as a script that somebody has put in the place of Python.
    beforeEach(() => {
      note = join(place.outside, 'started');
      python = join(place.outside, 'program');
      const script = `#!/bin/sh\nsleep 60 &\necho $! > '${note}.new'\nmv '${note}.new' '${note}'\nwait\n`;
      writeFileSync(python, script, { mode: 0o700 });
    });
    afterEach(() => {
      vi.useRealTimers();
      process.kill(Number(readFileSync(note, 'utf8')));
    });

    const NO_END = { outcome: 'failed', reason: 'the check of the sandbox did not end' };

    it('with the times of a test', async () => {
      const times = { killAfterMs: 2_000, giveUpAfterMs: 2_500 };
      expect(await checkSandbox({ python, acceptWeaker: true, times })).toEqual(NO_END);
    });

    it('when it cannot be killed either', async () => {
      const times = { killAfterMs: 60_000, giveUpAfterMs: 500 };
      expect(await checkSandbox({ python, acceptWeaker: true, times })).toEqual(NO_END);
      while (!existsSync(note)) await sleep(20);
    });

    it('longer than 30 seconds at a real start', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const ended = vi.fn();
      const check = checkSandbox({ python, acceptWeaker: true }).finally(ended);
      while (!existsSync(note)) await sleep(20);
      await vi.advanceTimersByTimeAsync(29_999);
      await sleep(100);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await check).toEqual(NO_END);
    });
  });

  it('reads the answer of a program that ended in time, also when the app was busy until later', async () => {
    const [note, go] = [join(place.outside, 'started'), join(place.outside, 'go')];
    const python = join(place.outside, 'program');
    const answer = '{"files": true, "ports": true, "udp": false, "landlock": 7}';
    const script = `echo $$ > '${note}.new'\nmv '${note}.new' '${note}'\nuntil [ -e '${go}' ]; do sleep 0.05; done\necho '${answer}'\n`;
    writeFileSync(python, `#!/bin/sh\n${script}`, { mode: 0o700 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const check = checkSandbox({ python, acceptWeaker: true });
    while (!existsSync(note)) await sleep(20);
    // From here on the app does nothing else, and so reads nothing, until the time is over.
    writeFileSync(go, '');
    const state = `/proc/${readFileSync(note, 'utf8').trim()}/stat`;
    const giveUp = performance.now() + 15_000;
    while (!readFileSync(state, 'utf8').includes(') Z '))
      expect(performance.now()).toBeLessThan(giveUp);
    vi.advanceTimersByTime(30_000);
    expect(await check).toMatchObject({ outcome: 'limited', files: true, landlock: 7 });
  });

  it('fails when Python cannot be started, and names no path', async () => {
    const missing = join(place.outside, 'none');
    expect(await checkSandbox({ python: missing, acceptWeaker: true })).toEqual({
      outcome: 'failed',
      reason: 'Python could not be started',
    });
  });
});
