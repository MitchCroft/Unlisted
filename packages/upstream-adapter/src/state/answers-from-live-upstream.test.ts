import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, type Installation } from '../person.test-helper.js';
import { answersFromReader, PLATFORMS } from './answers-from.js';

// The rule and the lists in `answers-from.ts` are a copy. This holds them against the pinned release.
const upstreamDirectory = liveUpstreamDirectory('the test of whose mail is an answer', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] whose mail counts as an answer (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('is the same as for upstream', async () => {
      const lists = (await upstream.ask(`
import json
from fuck_data_brokers import formcheck, inbound, registry
print(json.dumps({
    'platforms': list(inbound.PLATFORMS),
    'others': [*inbound.SHARED_MAIL, *inbound.HOSTED, *formcheck.FORM_HOSTS, *registry.SHARED_DOMAINS],
}))
`)) as { platforms: string[]; others: string[] };
      expect([...PLATFORMS].sort()).toEqual([...lists.platforms].sort());

      const brokers = [
        { email: 'Privacy@Alpha.example.org', website: 'https://www.alpha.example.net/a b' },
        { email: 'a@alpha.example.org', website: 'alpha.example.net; www.alpha.example.com/x' },
        { email: 'a@alpha.example.org', rights_url: 'https://docs.google.com/forms/d/abc' },
        { email: 'a@alpha.example.org', website: 'see our letter', rights_url: 'ftp://a.example' },
        { email: '', website: 'https://alpha.example.org' },
        ...[...lists.platforms, ...lists.others].flatMap((domain) => [
          { email: 'a@alpha.example.org', website: `https://alpha.${domain}/form` },
          { email: `alpha@${domain}`, rights_url: `https://${domain}/alpha` },
        ]),
      ];
      const theirs = (await upstream.ask(`
import json
from fuck_data_brokers import inbound
print(json.dumps([sorted(inbound.own_domains(broker)) for broker in json.loads(${JSON.stringify(JSON.stringify(brokers))})]))
`)) as string[][];
      const ours = brokers.map((broker) => {
        const from = answersFromReader({ brokers: { alpha: broker } })('alpha');
        return from?.domains.filter((domain) => !PLATFORMS.includes(domain)).sort() ?? [];
      });
      // A company whose own address is at such a service: here, every service is in the list anyway.
      expect(ours).toEqual(
        theirs.map((domains) => domains.filter((domain) => !PLATFORMS.includes(domain))),
      );
    });
  },
);
