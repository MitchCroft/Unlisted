import type { PrepareOptions } from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
} from './scripted-upstream.test-helper.js';

const NO_REMINDERS = { fdb_chase: answers({ reminders: [], complaints: [] }) };
/** A form that the recorded folder has already. */
const OLD_FORM = { ref: 'req-4c443394' };

/** Tools that write for so many brokers and then have nobody left, and count as upstream does. */
function writingFor(brokers: { letters: number; forms: number }): ScriptedUpstream {
  let made = 0;
  const left = { ...brokers };
  const write = (kind: 'letters' | 'forms', limit: string | undefined): { ref: string }[] => {
    const now = Math.min(Number(limit), left[kind]);
    left[kind] -= now;
    return Array.from({ length: now }, () => {
      made += 1;
      return { ref: `req-${made.toString(16).padStart(8, '0')}` };
    });
  };
  const forms: { ref: string }[] = [OLD_FORM];
  return new ScriptedUpstream(onTestFinished, {
    ...NO_REMINDERS,
    fdb_write_letters: ({ limit }) => ({ ok: true, value: { letters: write('letters', limit) } }),
    fdb_forms: ({ limit }) => {
      forms.push(...write('forms', limit));
      return { ok: true, value: { forms } };
    },
  });
}

const callsOf = ({ calls }: ScriptedUpstream, tool: string): object[] =>
  calls.filter(([name]) => name === tool).map(([, args]) => args);

describe('[job-cycle] prepare', () => {
  it('fetches the list first, and then writes in parts as large as upstream allows', async () => {
    const upstream = writingFor({ letters: 1_203, forms: 501 });
    expect(await upstream.gateway.prepare(person, { brokers: 'all' }, NEVER_STOPS)).toEqual({
      letters: 1_203,
      forms: 501,
      reminders: 0,
    });
    expect(upstream.jobs).toBe(1);
    expect(upstream.calls[0]).toEqual(['fdb_import_brokers', {}]);
    const part = { limit: '500', type: '' };
    expect(callsOf(upstream, 'fdb_write_letters')).toEqual([part, part, part]);
    expect(callsOf(upstream, 'fdb_forms')).toEqual([part, part]);
    expect(upstream.calls.at(-1)).toEqual(['fdb_chase', {}]);
    // A public registry can be slow to answer, or not answer at all.
    expect(upstream.timeouts.get('fdb_import_brokers')).toBeGreaterThan(4 * 60_000);
  });

  it('stops at the numbers it was given, and passes on which brokers', async () => {
    const upstream = writingFor({ letters: 2_000, forms: 2_000 });
    expect(
      await upstream.gateway.prepare(
        person,
        { brokers: 'people-search', letters: 700, forms: 500 },
        NEVER_STOPS,
      ),
    ).toEqual({ letters: 700, forms: 500, reminders: 0 });
    const type = 'people-search';
    expect(callsOf(upstream, 'fdb_write_letters')).toEqual([
      { limit: '500', type },
      { limit: '200', type },
    ]);
    expect(callsOf(upstream, 'fdb_forms')).toEqual([{ limit: '500', type }]);
  });

  it.each<Pick<PrepareOptions, 'letters' | 'forms'>>([
    { letters: -1 },
    { letters: 1.5 },
    { letters: NaN },
    { forms: -1 },
  ])('starts nothing for a number that is none: %o', async (wrong) => {
    const upstream = writingFor({ letters: 1, forms: 1 });
    await expect(
      upstream.gateway.prepare(person, { brokers: 'all', ...wrong }, NEVER_STOPS),
    ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'refused' });
    expect(upstream.jobs).toBe(0);
  });

  // No release does this. Without a limit, the job would go on until it is told to stop.
  it.each([
    ['fdb_write_letters', { letters: Infinity, forms: 0 }],
    ['fdb_forms', { letters: 0, forms: Infinity }],
  ])(
    'gives up when %s goes on for more brokers than there are, and says so',
    async (tool, brokers) => {
      const upstream = writingFor(brokers);
      const error = await failureOf(
        upstream.gateway.prepare(person, { brokers: 'all' }, NEVER_STOPS),
      );
      expect(error).toMatchObject({
        name: 'UpstreamError',
        problem: 'not-finished',
        message: expect.stringContaining(`20 calls to ${tool}`) as string,
      });
      expect(callsOf(upstream, tool)).toHaveLength(20);
    },
  );

  it.each<readonly [string, wrong: unknown]>([
    ['fdb_import_brokers', 'MARKER'],
    ['fdb_write_letters', { letters: 'MARKER' }],
    ['fdb_forms', { forms: [{ broker: 'MARKER' }] }],
    ['fdb_chase', { reminders: undefined }],
  ])('is not-finished when %s answers something else, and names it', async (tool, wrong) => {
    const upstream = new ScriptedUpstream(onTestFinished, {
      ...NO_REMINDERS,
      fdb_write_letters: answers({ letters: [] }),
      fdb_forms: answers({ forms: [] }),
      [tool]: answers(wrong),
    });
    const error = await failureOf(
      upstream.gateway.prepare(person, { brokers: 'all' }, NEVER_STOPS),
    );
    expect(error).toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
    expect(String(error)).toContain(tool);
    expect(String(error)).not.toContain('MARKER');
  });

  it('writes nothing when the list cannot be brought up to date', async () => {
    const upstream = new ScriptedUpstream(onTestFinished, {
      fdb_import_brokers: says("It failed: [Errno 28] No space left on device: '/MARKER'"),
    });
    const error = await failureOf(
      upstream.gateway.prepare(person, { brokers: 'all' }, NEVER_STOPS),
    );
    expect(error).toMatchObject({ problem: 'disk' });
    expect(String(error)).not.toContain('MARKER');
    expect(upstream.calls).toHaveLength(1);
  });
});
