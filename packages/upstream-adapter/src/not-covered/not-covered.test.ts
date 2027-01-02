import { asRequestRef } from '@unlisted/core';
import { HELD, RecordingRuns } from '@unlisted/testing';
import { describe, expect, it, type TestContext } from 'vitest';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
} from '../gateway/scripted-upstream.test-helper.js';

const WORDS = 'outside current regional coverage, no further requests';
const row = (ref: string, words = WORDS): string => `  ${ref}  2026-12-29  ${words}    company 1`;
/** What upstream prints for these requests, as one of so many pages. */
const pageOf = (refs: readonly string[], end: string): string =>
  [
    '  reference  sent  where it stands  their number  company',
    ...refs.map((ref) => row(ref)),
    end,
    '',
  ].join('\n');
const refs = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, at) => `req-${String(from + at).padStart(8, '0')}`);

function scripted(
  { onTestFinished }: TestContext,
  byState: unknown,
  pages: readonly string[] = [],
  runs = new RecordingRuns(),
) {
  const upstream = new ScriptedUpstream(
    onTestFinished,
    { fdb_status: answers({ by_state: byState }) },
    runs,
  );
  upstream.pages = pages;
  const ask = () => upstream.gateway.listNotCovered(person, HELD.stop);
  return { upstream, ask, runs };
}

describe('[contract-tests] [status-mapping] the requests that upstream has no checked way for', () => {
  it('are none when its totals name none, and then it is asked for nothing else', async (test) => {
    const { upstream, ask } = scripted(test, {
      'sent, waiting': 3,
      'off the list, no further requests': 1,
    });
    expect(await ask()).toEqual([]);
    expect(upstream.toolsCalled).toEqual(['fdb_status']);
    expect(upstream.commands).toEqual([]);
  });

  it('are on each page of its list, which is read no further than they go', async (test) => {
    const [first, second] = [refs(1, 50), refs(51, 2)];
    const { upstream, ask } = scripted(test, { [WORDS]: 52, 'sent, waiting': 60 }, [
      pageOf(first, '112 requests. Page 1 of 3. Next: list --page 2.'),
      pageOf(second, '112 requests. Page 2 of 3. Next: list --page 3.'),
    ]);
    expect(await ask()).toEqual([...first, ...second].map(asRequestRef));
    expect(upstream.commands).toEqual([
      ['list', '--hide', '--page', '1'],
      ['list', '--hide', '--page', '2'],
    ]);
  });

  it('tell the app of each command, which can save the record', async (test) => {
    const list = pageOf(refs(1, 1), '1 request.');
    const { ask, runs } = scripted(test, { [WORDS]: 1 }, [list]);
    await ask();
    expect(runs.events.map((event) => ('starts' in event ? 'starts' : 'ended'))).toEqual([
      ...['starts', 'ended'],
      ...['starts', 'ended'],
    ]);
  });

  it.for([
    ['fewer than it counts', pageOf(refs(1, 1), '1 request.')],
    ['more than it counts', pageOf(refs(1, 3), '3 requests.')],
    ['another page than the one it was asked for', pageOf(refs(1, 2), '2 requests. Page 2 of 2.')],
    ['no list', 'Something else\n'],
  ] as const)('[failure-contract] are not known when it lists %s', async ([, page], test) => {
    const { ask } = scripted(test, { [WORDS]: 2 }, [page]);
    await expect(ask()).rejects.toMatchObject({ problem: 'not-finished' });
  });

  it('[failure-contract] are not known when its totals are not there, or it refuses', async (test) => {
    for (const odd of [undefined, 5, { [WORDS]: 'many' }]) {
      const { upstream, ask } = scripted(test, odd);
      await expect(ask()).rejects.toMatchObject({ problem: 'not-finished' });
      expect(upstream.commands).toEqual([]);
    }
    const refusing = new ScriptedUpstream(test.onTestFinished, { fdb_status: says('No') });
    const failure = await failureOf(refusing.gateway.listNotCovered(person, HELD.stop));
    expect(failure).toMatchObject({ problem: 'refused' });
  });

  it('are asked for no further once the job is told to stop', async (test) => {
    const stop = new AbortController();
    const { upstream, ask } = scripted(test, { [WORDS]: 1 }, [pageOf(refs(1, 1), '1 request.')]);
    expect(await ask()).toHaveLength(1);
    stop.abort();
    await expect(upstream.gateway.listNotCovered(person, stop.signal)).rejects.toMatchObject({
      problem: 'not-finished',
    });
    expect(upstream.commands).toHaveLength(1);
  });
});
