import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import type { ToolArguments } from '../mcp/index.js';
import { installUpstream, Person, type Broker, type Installation } from '../person.test-helper.js';

// What upstream accepts in a profile and then says in the person's name
// (docs/research/jurisdiction-coverage.md, "Statements about the person that may be untrue"),
// on the real pinned release. If one of these fails, upstream has changed what it checks.
const upstreamDirectory = liveUpstreamDirectory('the profile contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.net' };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream profile (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      /** The first letter upstream writes for a person with this profile. Nothing is sent. */
      async function letterFor(test: TestContext, profile: ToolArguments): Promise<unknown> {
        const person = await Person.create(upstream, test.onTestFinished, {
          brokers: [ALPHA],
          profile,
        });
        const [letter] = await person.writeLetters();
        return person.rawState().requests[letter?.ref ?? '']?.['body'];
      }

      it('accepts a place, region and country that contradict each other, and the letter gives all three', async (test) => {
        const letter = await letterFor(test, {
          place: 'colorado',
          region: 'Texas',
          country: 'Canada',
        });
        expect(letter).toContain('I am a resident of Colorado');
        expect(letter).toContain('Location (no street address): Texas, Canada\n');
      });

      it('accepts a name of one word, and the letter calls it the full legal name', async (test) => {
        const letter = await letterFor(test, { name: 'Zoë' });
        expect(letter).toContain('Full legal name: Zoë\n');
      });

      it('accepts a profile without a city, and the letter then leaves it out without a word', async (test) => {
        const place = { place: 'australia', country: 'Australia' };
        const letter = await letterFor(test, { ...place, region: 'Tasmania' });
        expect(letter).toContain('Location (no street address): Tasmania, Australia\n');
        const nowhere = await letterFor(test, { place: 'australia' });
        expect(nowhere).toContain('Full legal name: ');
        expect(nowhere).not.toContain('Location');
      });

      it('refuses Hong Kong as the country if another place is chosen', async (test) => {
        const person = await Person.create(upstream, test.onTestFinished);
        const refusal = await person.refusal('fdb_setup', {
          name: 'Zoë Example',
          email: 'zoe@example.org',
          place: 'australia',
          country: 'Hong Kong',
        });
        expect(refusal).toContain('Country or territory matches Hong Kong');
      });
    },
  );
