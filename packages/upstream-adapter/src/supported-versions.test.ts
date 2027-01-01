import { describe, expect, it } from 'vitest';
import { isSupportedUpstreamVersion } from './supported-versions.js';

describe('[upstream-pinning] isSupportedUpstreamVersion', () => {
  it('accepts the version the research verified', () => {
    expect(isSupportedUpstreamVersion('1.0.0.post202612311641')).toBe(true);
  });

  it('refuses an unknown post-release rather than guessing', () => {
    expect(isSupportedUpstreamVersion('1.0.0.post202612290001')).toBe(false);
    expect(isSupportedUpstreamVersion('1.0.0')).toBe(false);
  });
});
