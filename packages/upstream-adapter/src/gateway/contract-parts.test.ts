import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GATEWAY_CONTRACT_PARTS } from './gateway-contract.js';

describe('[contract-tests] the suite for every gateway', () => {
  it('runs each of its parts on the real release, in a file of its own', () => {
    const folder = new URL('./', import.meta.url);
    const files = readdirSync(folder).filter((name) => /^contract-.*live-upstream/.test(name));
    expect(files.sort()).toEqual(
      GATEWAY_CONTRACT_PARTS.map((part) => `contract-${part}-live-upstream.test.ts`).sort(),
    );
    for (const part of GATEWAY_CONTRACT_PARTS) {
      const source = readFileSync(
        new URL(`contract-${part}-live-upstream.test.ts`, folder),
        'utf8',
      );
      expect(source).toMatch(
        new RegExp(`^ +describeGatewayContract\\(createHarness, \\['${part}'\\]\\);$`, 'm'),
      );
    }
  });
});
