import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The check command as it really runs, with the real check behind it. A system that lacks something is
 * made up by the test helper of the sandbox, which answers some questions to the kernel by itself.
 */
const file = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));
const COMMAND = file('apps/server/src/job-isolation/cli.ts');
const OTHER_KERNEL = file('packages/upstream-adapter/src/sandbox/kernel.test-helper.py');
/** The Python that the app starts. */
const PYTHON = '/usr/bin/python3';

const NO_LANDLOCK = { answers: [{ call: 'landlock_create_ruleset', answer: 38 }] };
const NO_FILTER = { answers: [{ call: 'prctl', argument: [0, 22], answer: 22 }] };

interface Ended {
  readonly exitCode: unknown;
  readonly output: string;
  readonly problem: string;
}

/** Runs the command to its end, on this kernel or one that answers differently. */
function check(
  setting: string | undefined,
  kernel?: object,
  nodeOptions: readonly string[] = [],
): Promise<Ended> {
  const node = [process.execPath, ...nodeOptions, '--import', 'tsx', COMMAND];
  const [program = '', ...args] =
    kernel === undefined ? node : [PYTHON, '-I', OTHER_KERNEL, JSON.stringify(kernel), ...node];
  const env = {
    PATH: process.env['PATH'],
    // None of these is its business, and none may be in what it says.
    SECRET_KEY: 'made-up-marker',
    SECRET_KEY_FILE: '/made-up-marker',
    DATABASE_URL: 'made-up-marker',
    ...(setting === undefined ? {} : { JOB_ISOLATION: setting }),
  };
  return new Promise((resolve) => {
    // Shorter than the test may take, so that one that does not end is not left behind.
    execFile(program, args, { env, timeout: 40_000 }, (error, output, problem) => {
      expect(output + problem).not.toContain('made-up-marker');
      resolve({ exitCode: error === null ? 0 : error.code, output, problem });
    });
  });
}

/** What the command says on this machine without the helper, and what these tests can use. */
function canPretend(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    execFileSync(PYTHON, ['-I', '-c', 'pass']);
    return true;
  } catch {
    return false;
  }
}

const SLOW = { timeout: 60_000 };

describe('[deployment] the command that checks whether jobs can run', SLOW, () => {
  it('says that a setting is wrong, without its value, and that is a no', async () => {
    const { exitCode, output, problem } = await check('made-up-marker');
    expect({ exitCode, problem }).toEqual({ exitCode: 1, problem: '' });
    expect(output).toBe(
      'No, because a setting is wrong.\n\n' +
        'JOB_ISOLATION must be exactly required or weaker, in small letters, without spaces or ' +
        'quotes. Leave the whole setting out for required: it may not be empty.\n\n' +
        'More under START-22 on this page:\n' +
        'https://github.com/MitchCroft/Unlisted/blob/main/docs/wiki/troubleshooting.md\n',
    );
  });

  // A check that gave up can leave a program behind, whose output Node would wait for.
  it('ends once it has answered, whatever is still open', async () => {
    const somethingOpen = 'data:text/javascript,setInterval(() => {}, 1000)';
    const { exitCode, output } = await check('wrong', undefined, ['--import', somethingOpen]);
    expect(exitCode).toBe(1);
    expect(output).toMatch(/^No, because a setting is wrong\./);
  });
});

describe.skipIf(!canPretend())('[isolation-rule-5] the command on real answers', SLOW, () => {
  it.each([undefined, 'required'])(
    'says no where files cannot be limited, and what is missing (JOB_ISOLATION: %s)',
    async (setting) => {
      expect(await check(setting, NO_LANDLOCK)).toEqual({
        exitCode: 1,
        problem: '',
        output:
          'No, jobs cannot run on this system.\n\n' +
          'No job can start, because this system cannot limit what a job can do. So no letters ' +
          'are written or sent, and no replies are read. Everything else works.\n\n' +
          'Reason: Landlock, which limits files, is not part of this kernel.\n\n' +
          'More under JOB-01 on this page:\n' +
          'https://github.com/MitchCroft/Unlisted/blob/main/docs/wiki/troubleshooting.md\n',
      });
    },
  );

  it('says yes there once weaker protection is accepted, and what that means', async () => {
    const { exitCode, output } = await check('weaker', NO_LANDLOCK);
    expect(exitCode).toBe(0);
    expect(output).toMatch(/^Yes, but only with weaker protection\.\n\n/);
    // This process and the ones that started it are ordinary programs, which others can look into.
    expect(output).toContain('It can also read SECRET_KEY');
    expect(output).toContain('More under JOB-03');
  });

  it('says no where system calls cannot be filtered, whatever was accepted', async () => {
    const { exitCode, output } = await check('weaker', NO_FILTER);
    expect(exitCode).toBe(1);
    expect(output).toContain('this kernel cannot filter system calls');
    expect(output).toContain('that does not help');
  });

  it('gives this system the same limits with `weaker` as without, if it has them', async () => {
    const plain = await check(undefined);
    const weaker = await check('weaker');
    const isLimited = plain.output.startsWith('Yes, jobs can run on this system.');
    if (process.env['GITHUB_ACTIONS'] === 'true') expect(isLimited).toBe(true);
    if (!isLimited) return;
    expect([plain.exitCode, weaker.exitCode]).toEqual([0, 0]);
    expect(weaker.output).toMatch(/^Yes, jobs can run on this system\.\n/);
    expect(weaker.output).toContain('JOB_ISOLATION is weaker, but that changes nothing');
  });
});
