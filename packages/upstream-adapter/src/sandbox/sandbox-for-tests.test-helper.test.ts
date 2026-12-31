import { beforeEach, describe, expect, it } from 'vitest';
import type { SandboxCheck } from './check.js';
import { sandboxForTests, type SandboxForTestsInput } from './sandbox-for-tests.test-helper.js';

const limited = { outcome: 'limited', udp: false } as const;
const EVERY_LIMIT: SandboxCheck = { ...limited, files: true, ports: true, landlock: 7 };
const NO_PORTS: SandboxCheck = { ...limited, files: true, ports: false, landlock: 1 };
const NO_FILES: SandboxCheck = { ...limited, files: false, ports: false, landlock: 0 };
const NO_FILTER: SandboxCheck = { outcome: 'no-support', reason: 'something is missing' };
const BROKEN: SandboxCheck = { outcome: 'failed', reason: 'the limits do not hold' };

describe('[isolation-rule-5] whether the tests of the sandbox run', () => {
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
  });

  function look(check: SandboxCheck, different: Partial<SandboxForTestsInput> = {}) {
    return sandboxForTests({
      environment: {},
      platform: 'linux',
      findPython: () => '/usr/bin/python3',
      check: () => Promise.resolve(check),
      warn: (message) => warnings.push(message),
      ...different,
    });
  }

  const inActions = { environment: { GITHUB_ACTIONS: 'true' } };

  it.each([{}, inActions])('runs them all where every limit can be set (%j)', async (where) => {
    expect(await look(EVERY_LIMIT, where)).toEqual({ python: '/usr/bin/python3', landlock: 7 });
    expect(warnings).toEqual([]);
  });

  it.each([
    ['cannot limit network ports', NO_PORTS, 1],
    ['cannot limit files', NO_FILES, 0],
  ])('runs what it can on a kernel that %s, and says so', async (what, check, landlock) => {
    expect(await look(check)).toEqual({ python: '/usr/bin/python3', landlock });
    expect(warnings).toEqual([
      expect.stringMatching(new RegExp(`^SKIPPED: .*this kernel ${what}`)),
    ]);
  });

  const cannotRun: [string, SandboxCheck, Partial<SandboxForTestsInput>][] = [
    ['something is missing', NO_FILTER, {}],
    ['this is not Linux', EVERY_LIMIT, { platform: 'darwin' }],
    ['this is not Linux', EVERY_LIMIT, { platform: 'win32' }],
    ['python3 was not found', EVERY_LIMIT, { findPython: () => undefined }],
  ];

  it.each(cannotRun)('skips them where %s, and says so', async (why, check, different) => {
    expect(await look(check, different)).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(new RegExp(`^SKIPPED: .*${why}`))]);
  });

  it.each([
    ...cannotRun,
    ['this kernel cannot limit files', NO_FILES, {}] as const,
    ['this kernel cannot limit network ports', NO_PORTS, {}] as const,
  ])('fails in GitHub Actions where %s', async (why, check, different) => {
    await expect(look(check, { ...different, ...inActions })).rejects.toThrow(why);
  });

  it.each([{}, inActions])('never skips a launcher that does not work (%j)', async (where) => {
    await expect(look(BROKEN, where)).rejects.toThrow('the limits do not hold');
  });
});
