import type { NetworkInterfaceInfo } from 'node:os';
import { beforeEach, describe, expect, it } from 'vitest';
import { liveUpstreamDirectory, type LiveUpstreamInput } from './live-upstream.test-helper.js';

const address = (internal: boolean): NetworkInterfaceInfo => ({
  address: internal ? '127.0.0.1' : '192.0.2.1',
  netmask: '255.0.0.0',
  family: 'IPv4',
  mac: '00:00:00:00:00:00',
  internal,
  cidr: null,
});
const loopback = { lo: [address(true)] };

describe('[contract-tests] where the live upstream tests find upstream', () => {
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
  });

  function directory(
    environment: LiveUpstreamInput['environment'],
    networkInterfaces: LiveUpstreamInput['networkInterfaces'] = loopback,
  ): string | undefined {
    return liveUpstreamDirectory('the sample check', {
      environment,
      networkInterfaces,
      warn: (message) => warnings.push(message),
    });
  }

  it.each([
    ['only loopback', loopback],
    ['no network interface at all', {}],
  ])('gives the directory when there is %s', (_name, interfaces) => {
    expect(directory({ UNLISTED_UPSTREAM_DIR: '/upstream' }, interfaces)).toBe('/upstream');
    expect(warnings).toEqual([]);
  });

  it.each([{}, { UNLISTED_UPSTREAM_DIR: '' }])(
    'skips on a developer machine without upstream (%j), and says what and why',
    (environment) => {
      expect(directory(environment)).toBeUndefined();
      expect(warnings).toEqual([
        expect.stringMatching(/^SKIPPED: the sample check.*UNLISTED_UPSTREAM_DIR is not set/),
      ]);
    },
  );

  it.each([{}, { UNLISTED_UPSTREAM_DIR: '' }])(
    'fails instead of skipping in GitHub Actions (%j)',
    (environment) => {
      expect(() => directory({ ...environment, GITHUB_ACTIONS: 'true' })).toThrow(
        'the sample check must run in CI',
      );
    },
  );

  it.each([{}, { GITHUB_ACTIONS: 'true' }])(
    'refuses to run upstream where another machine could be reached (%j)',
    (environment) => {
      expect(() =>
        directory(
          { ...environment, UNLISTED_UPSTREAM_DIR: '/upstream' },
          { ...loopback, eth0: [address(false)] },
        ),
      ).toThrow(/network.*eth0/);
    },
  );
});
