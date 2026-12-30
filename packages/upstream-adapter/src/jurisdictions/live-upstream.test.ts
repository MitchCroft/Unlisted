import { networkInterfaces } from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { JURISDICTION_EXPORT } from './jurisdictions.js';
import { compareKeys } from './matrix.js';
import { countCompanies, countWritten, runProbe, type ProbeResult } from './run-probe.js';

// The directory of an unpacked upstream wheel. Set it to compare the export with the real package:
// see docs/research/jurisdiction-coverage.md.
const upstreamDirectory = liveUpstreamDirectory('the jurisdiction export check', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const COUNTED = [
  'california',
  'colorado',
  'us_other',
  'canada_other',
  'eu',
  'spain',
  'uk',
  'australia',
];

const CHOICES = ['uk', 'australia', 'taiwan'];

describe.skipIf(upstreamDirectory === undefined)(
  '[jurisdictions] real upstream package (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  () => {
    let result: ProbeResult;

    beforeAll(async () => {
      result = await runProbe(upstreamDirectory ?? '', JURISDICTION_EXPORT.asOf);
    }, 180_000);

    it('has the same places as the export', () => {
      const keys = result.export.places.map((row) => row.key);
      expect(compareKeys(JURISDICTION_EXPORT, keys)).toEqual({ missing: [], removed: [] });
    });

    it('regenerates to exactly the committed export', () => {
      expect(result.export).toEqual(JURISDICTION_EXPORT);
    });

    // A few places of each kind, because each takes a second or two.
    it('counts as local the brokers that upstream really writes to, or offers a form for', async () => {
      const places = JURISDICTION_EXPORT.places.filter(({ key }) => COUNTED.includes(key));
      const written = await countWritten(
        upstreamDirectory ?? '',
        JURISDICTION_EXPORT.asOf,
        places.map((row) => row.key),
      );
      expect(places).toHaveLength(COUNTED.length);
      expect(written).toEqual(
        Object.fromEntries(
          places.map(({ key, localBrokers: { email, form } }) => [key, { email, form }]),
        ),
      );
    }, 180_000);

    // Two with ordinary letters, and one of the four where only sellers of work contacts are written to.
    it('[contract-tests] writes as many letters and forms for each choice as the export says', async () => {
      const places = JURISDICTION_EXPORT.places.filter(({ key }) => CHOICES.includes(key));
      const written = await countCompanies(
        upstreamDirectory ?? '',
        JURISDICTION_EXPORT.asOf,
        places.map((row) => row.key),
      );
      expect(places).toHaveLength(CHOICES.length);
      expect(written).toEqual(
        Object.fromEntries(
          places.map(({ key, companies }) => [
            key,
            // With people-search sites only, sellers of work contacts add nobody.
            { ...companies, peopleSearchWithWorkContacts: companies.peopleSearch },
          ]),
        ),
      );
    }, 180_000);

    it('tries to reach only the broker registry, and is refused', () => {
      expect(result.blockedHosts).toEqual(['cppa.ca.gov']);
    });
  },
);
