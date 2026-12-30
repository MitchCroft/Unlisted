import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { anyCommand } from './any-command.test-helper.js';
import { runToEnd } from './run-to-end.js';

// Through run-script.test.ts, the rest of it is tried with the launcher.
describe('[subprocess-only-in-adapter] a command that is run to its end', () => {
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
