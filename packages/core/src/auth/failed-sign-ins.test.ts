import { SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asAccountId } from '../ids.js';

const HOUR = 60 * 60_000;
const ann = asAccountId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const ben = asAccountId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');

describe('[audit-trail] failed sign-ins', () => {
  let app: SignInSetup;
  beforeEach(() => {
    app = new SignInSetup();
  });
  const details = () => app.audit.written.map((entry) => entry.details);

  it('become one entry for each account and reason when an hour is over', async () => {
    const { failed, timers, audit } = app;
    for (let index = 0; index < 300; index += 1) {
      failed.add('wrong-password', ann);
      failed.add('unknown-address');
    }
    failed.add('wrong-password', ben);
    failed.add('account-not-active', ben);
    await timers.advance(HOUR - 1);
    expect(details()).toEqual([]);
    await timers.advance(1);
    expect(details()).toEqual([
      { why: 'wrong-password', account: ann, count: 300, minutes: 60 },
      { why: 'unknown-address', count: 300, minutes: 60 },
      { why: 'wrong-password', account: ben, count: 1, minutes: 60 },
      { why: 'account-not-active', account: ben, count: 1, minutes: 60 },
    ]);
    // Nobody has shown that they are Ann or Ben.
    expect(
      audit.written.map(({ action, accountId, personId }) => [action, accountId, personId]),
    ).toEqual(Array(4).fill(['sign-in-failed', undefined, undefined]));
  });

  it('are counted anew after each entry, and nothing is written for an hour without any', async () => {
    const { failed, timers } = app;
    failed.add('unknown-address');
    await timers.advance(3 * HOUR);
    failed.add('unknown-address');
    failed.add('unknown-address');
    await timers.advance(3 * HOUR);
    expect(details().map(({ count }) => count)).toEqual([1, 2]);
  });

  it('are written at the end of the app, and leave no timer behind', async () => {
    const { failed, timers } = app;
    failed.add('wrong-password', ann);
    await timers.advance(90_000);
    await failed.stop();
    expect(details()).toEqual([{ why: 'wrong-password', account: ann, count: 1, minutes: 2 }]);
    expect(timers.count).toBe(0);
    await failed.stop();
    expect(details()).toHaveLength(1);
  });

  it('are all written when the app ends, also those that are just being written', async () => {
    const { audit, failed, timers } = app;
    let finish = (): void => undefined;
    const add = audit.add.bind(audit);
    vi.spyOn(audit, 'add').mockImplementationOnce(async (entry) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      await add(entry);
    });
    failed.add('unknown-address');
    await timers.advance(HOUR);
    const stopped = failed.stop();
    let isStopped = false;
    void stopped.then(() => {
      isStopped = true;
    });
    await timers.advance(0);
    expect(isStopped).toBe(false);
    finish();
    await stopped;
    expect(details()).toHaveLength(1);
  });

  it('fit into an entry, however many there were', async () => {
    const { failed } = app;
    for (let index = 0; index < 100_001; index += 1) failed.add('unknown-address');
    await failed.stop();
    expect(details().map(({ count }) => count)).toEqual([100_000]);
  });

  it('are in the log when they cannot be written, without what the error says', async () => {
    const { audit, failed, logger, timers } = app;
    audit.failure = Object.assign(new Error('marker'), { code: 'SQLITE_FULL' });
    failed.add('wrong-password', ann);
    failed.add('wrong-password', ann);
    await timers.advance(HOUR);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'Failed sign-ins could not be written into the audit trail',
        fields: {
          problemCode: expect.any(String) as string,
          why: 'wrong-password',
          count: 2,
          error: 'Error',
          code: 'SQLITE_FULL',
        },
      },
    ]);
  });

  it('are in the log once an hour when somebody has to wait, for whoever runs the app', async () => {
    const { failed, logger, timers } = app;
    failed.add('wrong-password', ann);
    expect(logger.entries).toEqual([]);
    for (let index = 0; index < 100; index += 1) failed.add('too-many-tries');
    expect(logger.entries.map(({ level }) => level)).toEqual(['warn']);
    await timers.advance(HOUR);
    failed.add('too-many-tries');
    expect(logger.entries).toHaveLength(2);
  });
});
