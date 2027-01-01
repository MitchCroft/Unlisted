import {
  EVERY_BROKER,
  FakeWaitingFormRepository,
  HELD,
  sendJobWorld,
  sendingWorld,
  testHash,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId } from '../ids.js';
import type { JobHold, JobResult } from '../jobs/job-handler.js';
import type { JobKind } from '../jobs/job.js';
import { UpstreamError } from '../ports/upstream.js';
import { formFingerprint } from './fingerprints.js';
import { ListWaitingForms } from './list-waiting-forms.js';

const { zoe } = sendingWorld;

/** Zoë, for whom a company with a form waits. */
async function world() {
  const it = await sendJobWorld.sendJob({ first: 1 });
  const { clock, gateway, logger } = it;
  gateway.brokers = [
    ...gateway.brokers,
    { key: 'form', name: 'Form', form: 'https://f.example.org' },
  ];
  await gateway.prepare(zoe, EVERY_BROKER, HELD.stop);
  const forms = new FakeWaitingFormRepository();
  const run = async (
    kind: JobKind,
    {
      result = { outcome: 'done' },
      hold = HELD,
      work = () => Promise.resolve(),
    }: {
      readonly result?: JobResult;
      readonly hold?: JobHold;
      readonly work?: () => Promise<unknown>;
    } = {},
  ) => {
    const handlers = new ListWaitingForms({ gateway, forms, hash: testHash, logger }).around({
      [kind]: {
        run: async () => {
          await work();
          return result;
        },
      },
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
  const form = async () => {
    const found = (await gateway.readRecord(zoe)).requests.find(({ via }) => via === 'form');
    if (found === undefined) throw new Error('No form');
    return found;
  };
  const lists = () => gateway.calls.filter(({ method }) => method === 'listForms').length;
  return { ...it, forms, run, form, lists };
}

describe('[action-cards] the forms that wait, for the page of a request', () => {
  it.each(['prepare', 'read_replies', 'act'] as const)(
    'are listed after a job %s',
    async (kind) => {
      const it = await world();
      const { formText = '', ref } = await it.form();
      expect(await it.run(kind)).toEqual({ outcome: 'done' });
      expect(await it.forms.find(zoe, ref)).toMatchObject({
        form: { page: 'https://f.example.org', enter: { request_text: formText } },
        fingerprint: formFingerprint({ ref, formText }, testHash),
      });
    },
  );

  it('are as they are after the job, and no program runs when none waits', async () => {
    const it = await world();
    const { formText = '', ref } = await it.form();
    await it.run('act');
    await it.run('act', { work: () => it.gateway.markSent(zoe, { ref, formText }, HELD.stop) });
    expect(await it.forms.find(zoe, ref)).toBeUndefined();
    expect(it.lists()).toBe(1);
  });

  it('are not asked for after another job, or when the job lost its person', async () => {
    const it = await world();
    await it.run('send_approved');
    await it.run('act', { hold: { ...HELD, confirm: () => Promise.resolve(false) } });
    expect(it.lists()).toBe(0);
  });

  it('[failure-contract] change nothing about the job when they cannot be listed', async () => {
    const it = await world();
    const { ref } = await it.form();
    await it.run('act');
    const failed = { outcome: 'failed', failure: 'letters-changed' } as const;
    Object.assign(it.gateway, {
      listForms: () => Promise.reject(new UpstreamError('no-sandbox', 'It cannot start')),
    });
    expect(await it.run('act', { result: failed })).toEqual(failed);
    expect(it.logger.entries.at(-1)).toMatchObject({ level: 'warn', fields: { personId: zoe } });
    expect(await it.forms.find(zoe, ref)).toBeDefined();
  });
});
