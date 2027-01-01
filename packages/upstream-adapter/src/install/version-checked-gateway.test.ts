import { describeError, type PersonId, type UpstreamGateway } from '@unlisted/core';
import { FakeUpstreamGateway, NEVER_STOPS, HELD, heldUntil } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { EVERY_JOB, isMailMethod } from '../gateway/every-method.test-helper.js';
import type { InstalledVersionReader } from './installed-version.js';
import { UPSTREAM_LOCK } from './upstream-lock.js';
import {
  UnsupportedUpstreamVersionError,
  VersionCheckedGateway,
  checkInstalledVersion,
} from './version-checked-gateway.js';

const person = 'p1' as PersonId;
const all = { brokers: 'all', workContacts: false, mayHaveGone: [] } as const;

function installed(version: string | undefined): InstalledVersionReader {
  return { read: () => Promise.resolve(version) };
}

/** Notes what each method was given, and answers with a text of its own. */
function recordingGateway(): { gateway: UpstreamGateway; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const gateway = new Proxy({} as UpstreamGateway, {
    get:
      (_target, method) =>
      (...given: unknown[]) => {
        calls.push([method, ...given]);
        return Promise.resolve(`the answer of ${String(method)}`);
      },
  });
  return { gateway, calls };
}

describe('[upstream-pinning] VersionCheckedGateway', () => {
  it.each(EVERY_JOB)(
    'starts %s on the pinned version, and changes nothing about it',
    async (method, run) => {
      const [checked, direct] = [recordingGateway(), recordingGateway()];
      const gateway = new VersionCheckedGateway(checked.gateway, installed(UPSTREAM_LOCK.version));
      expect(await run(gateway, person)).toBe(await run(direct.gateway, person));
      expect(checked.calls).toEqual(direct.calls);
      expect(checked.calls.map((call) => call.slice(0, 2))).toEqual([[method, person]]);
      expect(checked.calls[0]?.at(-1)).toBe(isMailMethod(method) ? HELD : NEVER_STOPS);
    },
  );

  it.each(EVERY_JOB)('refuses to start %s on an unsupported version', async (_method, run) => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed('1.0.0.post209901010000'));
    await expect(run(gateway, person)).rejects.toThrow(UnsupportedUpstreamVersionError);
    await expect(run(gateway, person)).rejects.toThrow(/1\.0\.0\.post209901010000/);
    expect(upstream.calls).toEqual([]);
  });

  it.each([
    ['an extra digit', `${UPSTREAM_LOCK.version}0`],
    ['a local part', `${UPSTREAM_LOCK.version}+local`],
    ['a missing digit', UPSTREAM_LOCK.version.slice(0, -1)],
    ['text in front', `0${UPSTREAM_LOCK.version}`],
  ])('refuses a version that is the pinned one with %s', async (_difference, version) => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(version));
    await expect(gateway.prepare(person, all, NEVER_STOPS)).rejects.toThrow(
      UnsupportedUpstreamVersionError,
    );
    expect(upstream.calls).toEqual([]);
  });

  it('refuses to start a job when upstream is not installed', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(undefined));
    await expect(gateway.prepare(person, all, NEVER_STOPS)).rejects.toThrow(/not installed/);
    expect(upstream.calls).toEqual([]);
  });

  it.each([
    ['is not installed', undefined, 'upstream is not installed'],
    [
      'is of another version',
      '1.0.0.post209901010000',
      'upstream 1.0.0.post209901010000 is installed, which this version of Unlisted does not support',
    ],
  ])('says in the log why, with a code, when upstream %s', async (_what, version, reason) => {
    const gateway = new VersionCheckedGateway(new FakeUpstreamGateway(), installed(version));
    const refused = gateway.prepare(person, all, NEVER_STOPS);
    expect(describeError(await refused.catch((error: unknown) => error))).toEqual({
      error: 'UnsupportedUpstreamVersionError',
      failure: 'not-finished',
      reason: `No job was started: ${reason} (supported: ${UPSTREAM_LOCK.version})`,
      problemCode: 'JOB-05',
    });
  });

  it('refuses to start a job when the version cannot be read', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, {
      read: () => Promise.reject(new Error('no python')),
    });
    await expect(gateway.prepare(person, all, NEVER_STOPS)).rejects.toThrow('no python');
    expect(upstream.calls).toEqual([]);
  });

  it('checks again for every job, because upstream can be replaced while the app runs', async () => {
    const { gateway: upstream, calls } = recordingGateway();
    const versions = [UPSTREAM_LOCK.version, '1.0.0.post209901010000'];
    const gateway = new VersionCheckedGateway(upstream, {
      read: () => Promise.resolve(versions.shift()),
    });
    await gateway.prepare(person, all, NEVER_STOPS);
    await expect(gateway.prepare(person, all, NEVER_STOPS)).rejects.toThrow(
      UnsupportedUpstreamVersionError,
    );
    expect(calls).toHaveLength(1);
  });

  it.each(EVERY_JOB)(
    'does not even look for the version before %s when it was told to stop',
    async (method, run) => {
      const { gateway: upstream, calls } = recordingGateway();
      const gateway = new VersionCheckedGateway(upstream, {
        read: () => Promise.reject(new Error('It looked for the version')),
      });
      const hold = heldUntil(AbortSignal.abort());
      // The inner one starts nothing either, and says so.
      expect(await run(gateway, person, hold)).toBe(`the answer of ${method}`);
      expect(calls.map((call) => call.at(-1))).toEqual([isMailMethod(method) ? hold : hold.stop]);
    },
  );

  it('can be asked without a job, with the same answer', async () => {
    await expect(checkInstalledVersion(installed(UPSTREAM_LOCK.version))).resolves.toBeUndefined();
    for (const version of [undefined, '1.0.0.post209901010000']) {
      await expect(checkInstalledVersion(installed(version))).rejects.toMatchObject({
        problemCode: 'JOB-05',
      });
    }
  });

  it('still reads the record, which is a file and starts no job', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(undefined));
    expect((await gateway.readRecord(person)).requests).toEqual([]);
    expect(upstream.calls).toEqual([{ method: 'readRecord', personId: person }]);
  });
});
