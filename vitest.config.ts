import { configDefaults, defineConfig } from 'vitest/config';
import { PartSequencer, SlowFileNote } from './packages/repo-automation/src/ci/test-parts.ts';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/server', 'apps/web'],
    passWithNoTests: false,
    // Only matters with --shard, which GitHub uses to run the tests in parts.
    sequence: { sequencer: PartSequencer },
    // What Vitest prints anyway, and a note on slow files in a run in parts.
    reporters: [...configDefaults.reporters, new SlowFileNote()],
  },
});
