import type { PersonId, UpstreamGateway } from '@unlisted/core';
import { FakeUpstreamGateway } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { InstalledVersionReader } from './installed-version.js';
import { UPSTREAM_LOCK } from './upstream-lock.js';
import {
  UnsupportedUpstreamVersionError,
  VersionCheckedGateway,
} from './version-checked-gateway.js';

const person = 'p1' as PersonId;

const jobs: readonly [string, (gateway: UpstreamGateway) => Promise<unknown>][] = [
  [
    'setProfile',
    (g) => g.setProfile(person, { name: 'Sam Sample', email: 'sam@example.org', place: 'other' }),
  ],
  ['prepare', (g) => g.prepare(person)],
  ['sendQueued', (g) => g.sendQueued(person, { acceptFirstLetterWarning: true })],
  ['readReplies', (g) => g.readReplies(person)],
];

function installed(version: string | undefined): InstalledVersionReader {
  return { read: () => Promise.resolve(version) };
}

describe('[upstream-pinning] VersionCheckedGateway', () => {
  it.each(jobs)('starts %s on the pinned version', async (method, run) => {
    const upstream = new FakeUpstreamGateway();
    await run(new VersionCheckedGateway(upstream, installed(UPSTREAM_LOCK.version)));
    expect(upstream.calls).toEqual([{ method, personId: person }]);
  });

  it.each(jobs)('refuses to start %s on an unsupported version', async (_method, run) => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed('1.0.0.post209901010000'));
    await expect(run(gateway)).rejects.toThrow(UnsupportedUpstreamVersionError);
    await expect(run(gateway)).rejects.toThrow(/1\.0\.0\.post209901010000/);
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
    await expect(gateway.prepare(person)).rejects.toThrow(UnsupportedUpstreamVersionError);
    expect(upstream.calls).toEqual([]);
  });

  it('refuses to start a job when upstream is not installed', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(undefined));
    await expect(gateway.prepare(person)).rejects.toThrow(/not installed/);
    expect(upstream.calls).toEqual([]);
  });

  it('refuses to start a job when the version cannot be read', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, {
      read: () => Promise.reject(new Error('no python')),
    });
    await expect(gateway.prepare(person)).rejects.toThrow('no python');
    expect(upstream.calls).toEqual([]);
  });

  it('checks again for every job, because upstream can be replaced while the app runs', async () => {
    const upstream = new FakeUpstreamGateway();
    const versions = [UPSTREAM_LOCK.version, '1.0.0.post209901010000'];
    const gateway = new VersionCheckedGateway(upstream, {
      read: () => Promise.resolve(versions.shift()),
    });
    await gateway.prepare(person);
    await expect(gateway.prepare(person)).rejects.toThrow(UnsupportedUpstreamVersionError);
    expect(upstream.calls).toHaveLength(1);
  });

  it('still lists requests, which reads a file and starts no job', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = new VersionCheckedGateway(upstream, installed(undefined));
    expect(await gateway.listRequests(person)).toEqual([]);
  });
});
