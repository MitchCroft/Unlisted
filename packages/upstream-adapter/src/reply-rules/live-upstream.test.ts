import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
} from '../mailbox/person.test-helper.js';

// What became of the four findings in upstream's own security review
// (docs/research/upstream-findings.md, section 11), on the real pinned release.
const upstreamDirectory = liveUpstreamDirectory('the reply-rules contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.net' };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream reply rules (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: 60_000 },
    () => {
      let upstream: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      const personWith = (test: TestContext, ...brokers: Broker[]): Promise<Person> =>
        Person.create(upstream.python, test.onTestFinished, { brokers });

      it('a negative limit is raised to 1', async (test) => {
        const person = await personWith(test, ALPHA);
        expect(await person.call('fdb_write_letters', { limit: '-1' })).toMatchObject({
          written: 1,
        });
      });
    },
  );
