import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { anyCommand } from '../sandbox/any-command.test-helper.js';
import { SubprocessCommands } from './upstream-commands.js';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-command-')));
afterAll(() => {
  rmSync(home, { recursive: true });
});
const MARKER = 'marker-of-something-personal';

/** Runs this in place of upstream. What upstream is told is in `$1` and so on. */
const output = (script: string, args: readonly string[] = [], timeoutMs?: number) =>
  new SubprocessCommands(
    (...given) =>
      () =>
        anyCommand('/bin/sh', ['-c', script, 'sh', ...given]),
    timeoutMs,
  ).output({ home, mail: {}, inherited: { PATH: '/usr/bin:/bin' } }, args);

describe('[upstream-as-dependency] one of the commands of upstream', () => {
  it('gives what it printed, and knows the folder and no mailbox', async () => {
    expect(
      await output('echo "$1 $2"; echo "$FDB_HOME"; env | grep -c SMTP || true', ['a', 'b']),
    ).toBe(`a b\n${home}\n0\n`);
  });

  it.each([
    ['says that it did not work', `echo ${MARKER}; echo ${MARKER} >&2; exit 1`, 'ended with 1'],
    ['is ended from outside', 'kill -9 $$', 'ended with SIGKILL'],
    ['takes too long', `echo ${MARKER}; sleep 30`, 'took too long'],
    ['prints without an end', 'yes', 'printed too much'],
  ])(
    '[failure-contract] fails when it %s, and repeats nothing of it',
    async (_case, script, why) => {
      const failed = output(script, [], why === 'took too long' ? 200 : 20_000);
      await expect(failed).rejects.toMatchObject({ problem: 'not-finished' });
      const message = await failed.catch((error: unknown) => String(error));
      expect(message).toContain(why);
      expect(message).not.toContain(MARKER);
    },
  );

  it('[failure-contract] says when the limits of a job cannot be set', async () => {
    const refused = new SubprocessCommands(() => () => anyCommand('/no/such/program', []));
    await expect(refused.output({ home, mail: {}, inherited: {} }, ['list'])).rejects.toMatchObject(
      { problem: 'not-finished', problemCode: 'JOB-02' },
    );
  });
});
