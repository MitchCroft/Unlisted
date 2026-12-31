import { defineConfig } from 'vitest/config';
import { PartSequencer } from './packages/repo-automation/src/ci/test-parts.ts';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/server', 'apps/web'],
    passWithNoTests: false,
    // Only matters with --shard, which GitHub uses to run the tests in parts.
    sequence: { sequencer: PartSequencer },
  },
});
