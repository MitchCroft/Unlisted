import { networkInterfaces } from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { JURISDICTION_EXPORT } from './jurisdictions.js';
import { compareKeys } from './matrix.js';
import { runProbe, type ProbeResult } from './run-probe.js';

// The directory of an unpacked upstream wheel. Set it to compare the export with the real package:
// see docs/research/jurisdiction-coverage.md.
const upstreamDirectory = liveUpstreamDirectory('the jurisdiction export check', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const MAKE_AGAIN =
  'The data about places is not that of this release. Make it again with the command in docs/research/jurisdiction-coverage.md, and commit it with the new pin';

describe.skipIf(upstreamDirectory === undefined)(
  '[jurisdictions] real upstream package (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  () => {
    let result: ProbeResult;

    beforeAll(async () => {
      result = await runProbe(upstreamDirectory ?? '', JURISDICTION_EXPORT.asOf);
    }, LIVE_TEST_LIMIT_MS);

    it('has the same places as the export', () => {
      const keys = result.export.places.map((row) => row.key);
      expect(compareKeys(JURISDICTION_EXPORT, keys), MAKE_AGAIN).toEqual({
        missing: [],
        removed: [],
      });
    });

    it('regenerates to exactly the committed export', () => {
      expect(result.export, MAKE_AGAIN).toEqual(JURISDICTION_EXPORT);
    });

    it('tries to reach only the broker registry, and is refused', () => {
      expect(result.blockedHosts).toEqual(['cppa.ca.gov']);
    });
  },
);
