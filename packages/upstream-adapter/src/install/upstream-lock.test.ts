import { describe, expect, it } from 'vitest';
import { isSupportedUpstreamVersion } from '../supported-versions.js';
import { UPSTREAM_LOCK, parseUpstreamLock, pipRequirement } from './upstream-lock.js';

const valid = {
  package: 'fuck-data-brokers',
  version: '1.0.0.post202601010000',
  wheel: {
    filename: 'fuck_data_brokers-1.0.0.post202601010000-py3-none-any.whl',
    sha256: 'a'.repeat(64),
  },
};

describe('[upstream-pinning] upstream.lock.json', () => {
  it('pins a version the adapter supports', () => {
    expect(isSupportedUpstreamVersion(UPSTREAM_LOCK.version)).toBe(true);
  });
});

describe('[upstream-pinning] parseUpstreamLock', () => {
  it('returns the exact version and hash', () => {
    expect(parseUpstreamLock(valid)).toEqual(valid);
  });

  it.each([
    ['is not an object', null],
    ['has no wheel', { ...valid, wheel: undefined }],
    ['names another package', { ...valid, package: 'something-else' }],
    ['has only the version the code reports', { ...valid, version: '1.0.0' }],
    ['has a range instead of a version', { ...valid, version: '>=1.0.0.post202601010000' }],
    ['has a short hash', { ...valid, wheel: { ...valid.wheel, sha256: 'abc123' } }],
    [
      'names the wheel of another version',
      {
        ...valid,
        wheel: {
          ...valid.wheel,
          filename: 'fuck_data_brokers-1.0.0.post202601020000-py3-none-any.whl',
        },
      },
    ],
  ])('refuses a lock file that %s', (_problem, value) => {
    expect(() => parseUpstreamLock(value)).toThrow(/upstream\.lock\.json/);
  });
});

describe('[upstream-pinning] pipRequirement', () => {
  it('gives pip the exact version and the hash to check it against', () => {
    expect(pipRequirement(parseUpstreamLock(valid))).toBe(
      `fuck-data-brokers==1.0.0.post202601010000 --hash=sha256:${'a'.repeat(64)}`,
    );
  });
});
