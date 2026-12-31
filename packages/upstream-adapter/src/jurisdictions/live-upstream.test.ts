import { networkInterfaces } from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { JURISDICTION_EXPORT } from './jurisdictions.js';
import { compareKeys } from './matrix.js';
import { countWritten, runProbe, type ProbeResult } from './run-probe.js';

// The directory of an unpacked upstream wheel. Set it to compare the export with the real package:
// see docs/research/jurisdiction-coverage.md.
const upstreamDirectory = liveUpstreamDirectory('the jurisdiction export check', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

/** A few places of each kind, because each takes some seconds. In Taiwan only sellers of work contacts count. */
const COUNTED = [
  'california',
  'colorado',
  'us_other',
  'canada_other',
  'eu',
  'spain',
  'uk',
  'australia',
  'taiwan',
];

describe.skipIf(upstreamDirectory === undefined)(
  '[jurisdictions] real upstream package (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  () => {
    const counted = JURISDICTION_EXPORT.places.filter(({ key }) => COUNTED.includes(key));
    let result: ProbeResult;
    let written: unknown;

    beforeAll(async () => {
      result = await runProbe(upstreamDirectory ?? '', JURISDICTION_EXPORT.asOf);
    }, LIVE_TEST_LIMIT_MS);

    beforeAll(async () => {
      written = await countWritten(upstreamDirectory ?? '', JURISDICTION_EXPORT.asOf, COUNTED);
    }, LIVE_TEST_LIMIT_MS);

    it('has the same places as the export', () => {
      const keys = result.export.places.map((row) => row.key);
      expect(compareKeys(JURISDICTION_EXPORT, keys)).toEqual({ missing: [], removed: [] });
    });

    it('regenerates to exactly the committed export', () => {
      expect(result.export).toEqual(JURISDICTION_EXPORT);
    });

    it('counts as local the brokers that upstream really writes to, or offers a form for', () => {
      // In the four regional places these are the companies in upstream's batch, which is another thing.
      const ordinary = counted.filter(({ letter }) => letter === 'written');
      expect(ordinary).toHaveLength(COUNTED.length - 1);
      expect(written).toMatchObject(
        Object.fromEntries(
          ordinary.map(({ key, localBrokers: { email, form } }) => [
            key,
            { localBrokers: { email, form } },
          ]),
        ),
      );
    });

    it('[contract-tests] writes as many letters and forms for each choice as the export says', () => {
      expect(counted).toHaveLength(COUNTED.length);
      expect(written).toMatchObject(
        Object.fromEntries(
          counted.map(({ key, companies }) => [
            key,
            // With people-search sites only, sellers of work contacts add nobody.
            { companies: { ...companies, peopleSearchWithWorkContacts: companies.peopleSearch } },
          ]),
        ),
      );
    });

    it('tries to reach only the broker registry, and is refused', () => {
      expect(result.blockedHosts).toEqual(['cppa.ca.gov']);
    });
  },
);
