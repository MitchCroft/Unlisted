import { problemCodeOf } from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import { failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

const PROFILE = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' };

describe('[upstream-contract] the limit of a change of details', () => {
  it('is 15 minutes, and then the operator is told that the public registry may be out of reach', async () => {
    const upstream = new ScriptedUpstream(onTestFinished, {
      fdb_setup: () => {
        throw new UpstreamMcpError('timeout', 'Upstream did not finish fdb_setup');
      },
    });
    const error = await failureOf(upstream.gateway.setProfile(person, PROFILE, NEVER_STOPS));
    expect(error).toMatchObject({
      name: 'UpstreamError',
      problem: 'not-finished',
      message: expect.stringMatching(/15 minutes.*public registry at cppa\.ca\.gov/) as string,
    });
    expect(problemCodeOf(error)).toBe('BROKERS-01');
    expect(String(error)).not.toContain('goes on');
    expect(upstream.calls.map(([tool]) => tool)).toEqual(['fdb_setup']);
    expect(upstream.timeouts.get('fdb_setup')).toBe(15 * 60_000);
  });
});
