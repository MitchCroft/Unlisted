import type { SandboxCheck } from '@unlisted/upstream-adapter';
import { describe, expect, it, vi } from 'vitest';
import { findJobLimits, type JobLimits, type JobLimitsParts } from './find-job-limits.js';

const NO_LANDLOCK = 'Landlock, which limits files, is not part of this kernel';
const NO_FILTER = 'this kernel cannot filter system calls';

const limited = (files: boolean, ports = false, udp = false): SandboxCheck => ({
  outcome: 'limited',
  landlock: files ? 7 : 0,
  files,
  ports,
  udp,
});
const everything = limited(true, true, true);
const allButUdp = limited(true, true);
const filesOnly = limited(true);
const filterOnly = limited(false);
const lacks = (reason: string): SandboxCheck => ({ outcome: 'no-support', reason });
const failed: SandboxCheck = { outcome: 'failed', reason: 'Python could not be started' };

/** What a system answers without weaker protection, and with it. */
function system(strict: SandboxCheck, weaker = strict, isKeyOpen = false) {
  return {
    check: vi.fn<JobLimitsParts['check']>((acceptWeaker) =>
      Promise.resolve(acceptWeaker ? weaker : strict),
    ),
    isKeyOpen: () => isKeyOpen,
  };
}

describe('[isolation-rule-5] what limits the jobs on this system', () => {
  it.each<[string, SandboxCheck, JobLimits]>([
    ['every limit', everything, { kind: 'full' }],
    ['all but the one on UDP', allButUdp, { kind: 'no-udp-limits' }],
    ['all but the one on ports', filesOnly, { kind: 'no-port-limits' }],
    ['nothing', lacks(NO_LANDLOCK), { kind: 'none', reason: NO_LANDLOCK }],
    [
      'nothing, because the check failed',
      failed,
      { kind: 'check-failed', reason: 'Python could not be started' },
    ],
  ])('is %s, and with `required` nothing weaker is even tried', async (_what, answer, found) => {
    const here = system(answer, filterOnly, true);
    expect(await findJobLimits('required', here)).toEqual(found);
    expect(here.check.mock.calls).toEqual([[false]]);
  });

  it.each<[string, SandboxCheck, JobLimits]>([
    ['every limit', everything, { kind: 'full' }],
    ['all but the one on UDP', allButUdp, { kind: 'no-udp-limits' }],
    ['all but the one on ports', filesOnly, { kind: 'no-port-limits' }],
  ])('is %s also with `weaker`, where the system has it', async (_what, answer, found) => {
    expect(await findJobLimits('weaker', system(answer, filterOnly, true))).toEqual(found);
  });

  it.each([true, false])(
    'is weaker protection where it was accepted and files cannot be limited (key open: %s)',
    async (isKeyOpen) => {
      const here = system(lacks(NO_LANDLOCK), filterOnly, isKeyOpen);
      expect(await findJobLimits('weaker', here)).toEqual({
        kind: 'weaker',
        reason: NO_LANDLOCK,
        isKeyOpen,
      });
    },
  );

  it('names what `weaker` does not help with, when that is missing as well', async () => {
    expect(await findJobLimits('weaker', system(lacks(NO_LANDLOCK), lacks(NO_FILTER)))).toEqual({
      kind: 'none',
      reason: NO_FILTER,
    });
  });

  // Nobody asked for weaker protection here, so an answer that describes it cannot be right.
  it.each(['required', 'weaker'] as const)(
    'is unknown when the check without weaker protection says that files are open (%s)',
    async (setting) => {
      const here = system(filterOnly);
      expect(await findJobLimits(setting, here)).toEqual({
        kind: 'check-failed',
        reason: 'the check of the sandbox gave an unexpected answer',
      });
      expect(here.check.mock.calls).toEqual([[false]]);
    },
  );

  it('is nothing where `weaker` does not help either', async () => {
    const answer = lacks(NO_FILTER);
    expect(await findJobLimits('weaker', system(answer))).toEqual({
      kind: 'none',
      reason: NO_FILTER,
    });
  });

  it('is unknown when only the second check fails', async () => {
    expect(await findJobLimits('weaker', system(lacks(NO_LANDLOCK), failed))).toEqual({
      kind: 'check-failed',
      reason: 'Python could not be started',
    });
  });

  // A failure is no lack of the system, so weaker protection must not cover it up.
  it('stays unknown with `weaker` when the first check fails', async () => {
    const here = system(failed, filterOnly);
    expect(await findJobLimits('weaker', here)).toMatchObject({ kind: 'check-failed' });
    expect(here.check).toHaveBeenCalledTimes(1);
  });
});
