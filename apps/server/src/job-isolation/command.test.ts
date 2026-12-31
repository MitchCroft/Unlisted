import { describe, expect, it } from 'vitest';
import type { JobSettings } from '../config.js';
import { runCheckCommand } from './command.js';

const ask = (settings: Partial<JobSettings>, isKeyOpen: boolean) =>
  runCheckCommand(
    () => ({ jobIsolation: 'weaker', jobPython: '/python', isContainer: true, ...settings }),
    () => Promise.resolve({ kind: 'weaker', reason: 'made-up reason', isKeyOpen }),
  );

describe('[isolation-rule-5] the check command where only weaker protection is possible', () => {
  it('says no in a container that the app would refuse to start in', async () => {
    const { canJobsRun, text } = await ask({}, true);
    expect(canJobsRun).toBe(false);
    expect(text).toMatch(/^No, the app does not start like this\.\n\nJobs would run with weaker/);
    expect(text).toContain('--cap-drop ALL');
    expect(text).toContain('More under START-31');
  });

  it('says yes there when the key is out of reach, and outside of a container', async () => {
    for (const answer of [await ask({}, false), await ask({ isContainer: false }, true)]) {
      expect(answer.canJobsRun).toBe(true);
      expect(answer.text).toMatch(/^Yes, but only with weaker protection\./);
      expect(answer.text).toContain('More under JOB-03');
    }
  });
});
