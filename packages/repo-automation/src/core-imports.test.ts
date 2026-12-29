import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// The type-aware parser only accepts files that belong to a project, so the sample source stands in
// for a file that exists. Nothing is written to it.
const coreFile = fileURLToPath(new URL('../../core/src/index.ts', import.meta.url));

const eslint = new ESLint({
  cwd: repoRoot,
  ruleFilter: ({ ruleId }) => ruleId === 'no-restricted-imports',
});

/** Lints the source as if it were a file in packages/core/src, with the repository's own config. */
async function lintInCore(source: string): Promise<readonly (string | null)[]> {
  const results = await eslint.lintText(source, { filePath: coreFile });
  return results.flatMap((result) => result.messages.map((message) => message.ruleId));
}

describe('[core-is-pure] lint rule for imports in packages/core', () => {
  // The first lint starts the TypeScript project service, which can take several seconds.
  const timeout = 60_000;

  it.each(['better-sqlite3', 'pg', '@electric-sql/pglite', '@unlisted/db'])(
    'refuses an import of %s',
    async (name) => {
      const messages = await lintInCore(`import * as sample from '${name}';\nvoid sample;\n`);
      expect(messages).toEqual(['no-restricted-imports']);
    },
    timeout,
  );

  it(
    'still allows an import from within the package',
    async () => {
      const messages = await lintInCore("import * as sample from './sample.js';\nvoid sample;\n");
      expect(messages).toEqual([]);
    },
    timeout,
  );
});
