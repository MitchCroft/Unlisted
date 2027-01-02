import { networkInterfaces } from 'node:os';
import { checkPlace } from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, type Installation } from '../person.test-helper.js';
import { JURISDICTION_EXPORT, placeInUse } from './jurisdictions.js';

// `placeInUse` is a copy of what upstream does by itself when it loads a record. This holds it against the
// pinned release. If it fails for a new one, upstream may have got another place that people are put in:
// see docs/upstream/versioning.md.
const upstreamDirectory = liveUpstreamDirectory('the test of the place that upstream uses', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ASK = (people: readonly object[]): string => `
import json
from fuck_data_brokers import storage
people = json.loads(${JSON.stringify(JSON.stringify(people))})
for each in people:
    storage.moved_place(each)
print(json.dumps([each['place'] for each in people]))
`;

const { countries, places, regions } = JURISDICTION_EXPORT;
const US = 'United States';
const SPELLINGS = [
  ...[
    'Oklahoma',
    'oklahoma',
    ' OKLAHOMA ',
    'OK',
    'ok',
    'O.K.',
    'US-OK',
    'usok',
    'Oklahóma',
    'Okla.',
  ],
  ...['Tulsa, OK', 'Tulsa OK', 'OK 74103', 'Oklahoma City', 'Oklahoma, USA', 'Oklahoma County', ''],
];

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] [profile] the place that upstream uses for somebody (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('is the one that we expect, for every place, state and country, however it is written', async () => {
      const all = [
        ...SPELLINGS.flatMap((region) =>
          [US, 'USA', 'us', '', 'Canada', 'Nowhere', 'U.S.', 'США', '美国'].map((country) => ({
            ...{ place: 'us_other', region, country },
          })),
        ),
        ...places.flatMap(({ key }) => [
          { place: key, region: 'Oklahoma', country: US },
          { place: key, region: '', country: '' },
        ]),
        ...regions.flatMap(({ place, code, name }) =>
          [code, name, `US-${code}`].map((region) => ({ place, region, country: US })),
        ),
        ...regions.map(({ name }) => ({ place: 'us_other', region: name, country: US })),
        ...countries.flatMap(({ code, name, otherNames }) =>
          [code, name, ...otherNames].map((country) => ({
            ...{ place: 'us_other', region: 'Oklahoma', country },
          })),
        ),
      ];
      // Upstream knows fewer names of countries than the app. Nobody who is saved has this place and another country.
      const people = all.filter(({ place, country }) => {
        const { outcome } = checkPlace(JURISDICTION_EXPORT, { place, region: '', country });
        return place !== 'us_other' || country === '' || outcome !== 'stop';
      });
      const theirs = (await upstream.ask(ASK(people))) as readonly string[];
      expect(people.map((each) => [each, placeInUse(each)])).toEqual(
        people.map((each, index) => [each, theirs[index]]),
      );
      const moved = people.filter((each) => placeInUse(each) !== each.place);
      expect(moved.length).toBeGreaterThan(30);
      // Nobody can choose the place that they would be taken out of again.
      for (const each of moved) {
        const { place, region } = each;
        // Without a country nothing is saved at all.
        const country = each.country === '' ? US : each.country;
        const at = JSON.stringify(each);
        expect(checkPlace(JURISDICTION_EXPORT, { place, region, country }).outcome, at).toBe(
          'stop',
        );
        const own = { place: placeInUse(each), region, country };
        expect(checkPlace(JURISDICTION_EXPORT, own).outcome, at).not.toBe('stop');
      }
    });
  },
);
