import {
  FakeRequestRepository,
  HELD,
  NEVER_STOPS,
  sendJobWorld,
  sendingWorld,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId } from '../ids.js';
import type { JobHold, JobResult } from '../jobs/job-handler.js';
import type { JobKind } from '../jobs/job.js';
import { UpstreamError } from '../ports/upstream.js';
import { ListNotCovered } from './list-not-covered.js';

const { zoe } = sendingWorld;
const STOPPED = new AbortController();
STOPPED.abort();

/** Zoë, with letters for two companies. The removal tool has no checked way to the first one. */
async function world() {
  const it = await sendJobWorld.sendJob({ first: 2 });
  const { clock, gateway, logger } = it;
  const requests = new FakeRequestRepository([zoe]);
  const all = (await gateway.readRecord(zoe)).requests;
  const [first] = all;
  if (first === undefined) throw new Error('No request');
  gateway.isCovered = (brokerKey) => brokerKey !== first.brokerKey;
  const run = async (
    kind: JobKind,
    {
      hold = HELD,
      work = () => Promise.resolve({ outcome: 'done' }),
    }: { readonly hold?: JobHold; readonly work?: () => Promise<JobResult> } = {},
  ) => {
    const handlers = new ListNotCovered({ gateway, requests, logger }).around({
      [kind]: { run: work },
    });
    const at = { createdAt: clock.now(), startedAt: clock.now(), finishedAt: undefined };
    return handlers[kind]?.run(
      {
        ...{ id: asJobId('job'), personId: zoe, kind, state: 'running', arguments: {}, ...at },
        ...{ requestedBy: undefined, exitCode: undefined, failure: undefined },
      },
      hold,
    );
  };
  const known = async () => [...((await requests.load(zoe))?.notCovered ?? [])];
  const asked = () => gateway.calls.filter(({ method }) => method === 'listNotCovered').length;
  return { ...it, first, requests, run, known, asked };
}

describe('[status-mapping] the requests that the removal tool has no checked way for', () => {
  it.each(['update_profile', 'prepare', 'send_approved', 'act', 'read_replies'] as const)(
    'are asked for after a job %s',
    async (kind) => {
      const it = await world();
      expect(await it.run(kind)).toEqual({ outcome: 'done' });
      expect(await it.known()).toEqual([it.first.ref]);
    },
  );

  it('are as they are after the job, so they come back when there is a way again', async () => {
    const it = await world();
    await it.run('update_profile');
    await it.run('update_profile', {
      work: () => {
        it.gateway.isCovered = () => true;
        return Promise.resolve({ outcome: 'done' });
      },
    });
    expect(await it.known()).toEqual([]);
  });

  it('are asked for after a job that failed, which can have changed the record before that', async () => {
    const it = await world();
    const failed = { outcome: 'failed', failure: 'not-finished' } as const;
    expect(await it.run('act', { work: () => Promise.resolve(failed) })).toEqual(failed);
    expect(await it.known()).toEqual([it.first.ref]);

    it.gateway.isCovered = () => true;
    const why = new UpstreamError('not-finished', 'It ended');
    await expect(it.run('update_profile', { work: () => Promise.reject(why) })).rejects.toBe(why);
    expect(await it.known()).toEqual([]);
  });

  it('are not asked for when the job lost its person, was told to stop or changes no record', async () => {
    const it = await world();
    await it.run('act', { hold: { ...HELD, confirm: () => Promise.resolve(false) } });
    await it.run('act', { hold: { ...HELD, stop: STOPPED.signal } });
    await it.run('test_mailbox');
    expect(it.asked()).toBe(0);
  });

  it('start no program for somebody without requests', async () => {
    const it = await world();
    await it.run('act');
    Object.assign(it.gateway, {
      readRecord: () => Promise.resolve({ requests: [], waiting: [], mailRead: [] }),
    });
    await it.run('act');
    expect(it.asked()).toBe(1);
    expect(await it.known()).toEqual([]);
  });

  it('[failure-contract] stay as they were when the question fails, and the job ends as it did', async () => {
    const it = await world();
    await it.run('act');
    Object.assign(it.gateway, {
      listNotCovered: () => Promise.reject(new UpstreamError('not-finished', 'It cannot tell')),
    });
    expect(await it.run('act', { hold: { ...HELD, stop: NEVER_STOPS } })).toEqual({
      outcome: 'done',
    });
    expect(await it.known()).toEqual([it.first.ref]);
    const entry = it.logger.entries.at(-1);
    expect(entry).toMatchObject({
      level: 'warn',
      fields: { jobId: 'job', personId: zoe, problemCode: 'JOB-07' },
    });
    expect(JSON.stringify(entry)).not.toContain(it.first.brokerName);
  });
});
