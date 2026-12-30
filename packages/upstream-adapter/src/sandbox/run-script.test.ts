import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runUpstreamScript, type UpstreamScript } from './run-script.js';
import { sandboxOnThisMachine } from './sandbox-for-tests.test-helper.js';

const machine = await sandboxOnThisMachine();
const python = machine?.python ?? '';
const landlock = machine?.landlock ?? 0;

describe.skipIf(machine === undefined)(
  '[isolation-rule-5] a script that asks upstream something for research',
  { timeout: 30_000 },
  () => {
    let root: string;

    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-script-')));
      mkdirSync(join(root, 'package'));
      writeFileSync(join(root, 'package', 'made_up_upstream.py'), "ANSWER = 'made-up'\n");
    });
    afterEach(() => {
      rmSync(root, { recursive: true });
    });

    function run(source: string, options: Partial<UpstreamScript> = {}): Promise<unknown> {
      const script = join(root, 'script.py');
      writeFileSync(script, `import json, os, sys\n${source}\n`);
      const upstreamDirectory = join(root, 'package');
      return runUpstreamScript({
        python,
        script,
        upstreamDirectory,
        timeoutMs: 20_000,
        ...options,
      });
    }

    it('gets its arguments and input, can load the package, and gives what it prints', async () => {
      const source =
        'import made_up_upstream\nprint(json.dumps([made_up_upstream.ANSWER, sys.argv[1:], json.load(sys.stdin)]))';
      expect(
        await run(source, { arguments: ['one', 'two'], input: '{"three":"gelöscht"}' }),
      ).toEqual(['made-up', ['one', 'two'], { three: 'gelöscht' }]);
    });

    it('has a folder of its own, which is empty and closed to others, and gone afterwards', async () => {
      const source =
        "import tempfile\nprint(json.dumps([os.getcwd(), os.environ['FDB_HOME'], os.listdir('.'), oct(os.stat('.').st_mode)[-3:], tempfile.gettempdir()]))";
      const [folder, home, files, mode, temporary] = (await run(source)) as [string, ...unknown[]];
      expect([home, files, mode, temporary]).toEqual([folder, [], '700', folder]);
      expect(existsSync(folder)).toBe(false);
    });

    it('gets the variables that it is given, and none of the environment of the app', async () => {
      const print = 'print(json.dumps(sorted(os.environ)))';
      expect(await run(print, { environment: { FDB_SMTP_PORT: '0' } })).toEqual([
        'FDB_HOME',
        'FDB_SMTP_PORT',
        'LC_ALL',
      ]);
    });

    // In the strict form, so that a script which copes with a refusal is noticed.
    const refused: [string, string][] = [
      ['starts a program', "os.execv('/bin/true', ['true'])"],
      ['reaches for the network', 'import socket\nsocket.socket()'],
    ];
    if (landlock > 0) refused.push(['reads another file', "open('/etc/passwd')"]);
    it.each(refused)('ends without an answer when it %s', async (_, line) => {
      const coping = `try:\n    ${line.replaceAll('\n', '\n    ')}\nexcept OSError:\n    pass\nprint('1')`;
      await expect(run(coping)).rejects.toThrow('script.py ended with SIGSYS');
    });

    it('says why it failed', async () => {
      await expect(run("sys.exit('made-up reason')")).rejects.toThrow(
        /script\.py ended with 1.*made-up reason/s,
      );
      await expect(run("print('not JSON')")).rejects.toThrow(
        'script.py printed something unexpected',
      );
    });

    it('is stopped when it takes too long', async () => {
      await expect(run('import time\ntime.sleep(60)', { timeoutMs: 1_000 })).rejects.toThrow(
        'script.py ended with SIGKILL',
      );
    });

    it('is not held up when it leaves its input unread', async () => {
      expect(await run("print('1')", { input: 'x'.repeat(1_000_000) })).toBe(1);
    });
  },
);
