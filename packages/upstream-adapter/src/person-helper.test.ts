import { describe, expect, it } from 'vitest';
import { installUpstream } from './person.test-helper.js';
import { pythonOnThisMachine } from './sandbox/sandbox-for-tests.test-helper.js';

// The live tests show that upstream needs no more than it gets, because a refusal ends it there. They
// would pass just the same without that, so it is looked at here. This does not start upstream.
describe.skipIf(pythonOnThisMachine() === undefined)(
  '[contract-tests] how the live tests start upstream',
  () => {
    it.each([
      ['as it is', undefined],
      ['after some Python of the test', 'pass'],
    ])('is in the strict form and never with weaker protection: %s', (_, startUp) => {
      const upstream = installUpstream('/made-up/package', startUp);
      try {
        for (const start of [upstream.mcp, upstream.run('status')]) {
          const { args } = start({ FDB_HOME: '/made-up/person' });
          expect(args.at(-2)).toMatch(/\/launcher\.py$/);
          expect(JSON.parse(args.at(-1) ?? '')).toMatchObject({
            strict: true,
            acceptWeaker: false,
            readable: ['/made-up/package'],
          });
        }
      } finally {
        upstream.remove();
      }
    });
  },
);
