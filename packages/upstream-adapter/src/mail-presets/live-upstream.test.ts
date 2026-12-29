import { execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { MAIL_PRESETS } from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, type Installation } from '../person.test-helper.js';

const upstreamDirectory = liveUpstreamDirectory('the check of the Microsoft domains', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const READ_PROVIDERS = `
import json
from fuck_data_brokers import person
print(json.dumps(sorted(person.PROVIDERS)))
`;

/** The names under which Microsoft gives addresses to people, before the ending. */
const MICROSOFT_NAME = /^(?:outlook|hotmail|live|msn|windowslive)\./;

describe.skipIf(upstreamDirectory === undefined)(
  '[mail-presets] real upstream package (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  () => {
    let upstream: Installation;

    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('names the same Microsoft domains as the preset', () => {
      const answer = execFileSync(upstream.python, ['-I', '-c', READ_PROVIDERS], {
        env: {},
        encoding: 'utf8',
      });
      const providers = JSON.parse(answer) as string[];
      const preset = MAIL_PRESETS.find(({ id }) => id === 'microsoft');
      expect([...(preset?.domains ?? [])].sort()).toEqual(
        providers.filter((domain) => MICROSOFT_NAME.test(domain)),
      );
    });
  },
);
