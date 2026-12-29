import type { PersonId, UpstreamGateway } from '@unlisted/core';
import { FakeUpstreamGateway } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { EVERY_JOB } from '../gateway/every-method.test-helper.js';
import type { InstalledVersionReader } from './installed-version.js';
import { UPSTREAM_LOCK } from './upstream-lock.js';
import {
  UnsupportedUpstreamVersionError,
  VersionCheckedGateway,
} from './version-checked-gateway.js';

const person = 'p1' as PersonId;
const all = { brokers: 'all' } as const;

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
    await expect(gateway.prepare(person, all)).rejects.toThrow(UnsupportedUpstreamVersionError);
    expect(upstream.calls).toEqual([]);
  });

  it('refuses to start a job when upstream is not installed', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(undefined));
    await expect(gateway.prepare(person, all)).rejects.toThrow(/not installed/);
    expect(upstream.calls).toEqual([]);
  });

  it('refuses to start a job when the version cannot be read', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, {
      read: () => Promise.reject(new Error('no python')),
    });
    await expect(gateway.prepare(person, all)).rejects.toThrow('no python');
    expect(upstream.calls).toEqual([]);
  });

  it('checks again for every job, because upstream can be replaced while the app runs', async () => {
    const { gateway: upstream, calls } = recordingGateway();
    const versions = [UPSTREAM_LOCK.version, '1.0.0.post209901010000'];
    const gateway = new VersionCheckedGateway(upstream, {
      read: () => Promise.resolve(versions.shift()),
    });
    await gateway.prepare(person, all);
    await expect(gateway.prepare(person, all)).rejects.toThrow(UnsupportedUpstreamVersionError);
    expect(calls).toHaveLength(1);
  });

  it('still reads the record, which is a file and starts no job', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(undefined));
    expect((await gateway.readRecord(person)).requests).toEqual([]);
    expect(upstream.calls).toEqual([{ method: 'readRecord', personId: person }]);
  });
});
