import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// The type-aware parser only accepts files that belong to a project, so the sample source stands in
// for files that exist: one directly in src and one in a folder below it. Nothing is written to them.
const topLevelFile = fileURLToPath(new URL('../../core/src/index.ts', import.meta.url));
const nestedFile = fileURLToPath(new URL('../../core/src/access/authorise.ts', import.meta.url));

const purityRules = ['no-restricted-imports', 'no-restricted-syntax'];

const eslint = new ESLint({
  cwd: repoRoot,
  ruleFilter: ({ ruleId }) => purityRules.includes(ruleId),
});

/** Lints the source as if it were a file in packages/core/src, with the repository's own config. */
async function lintInCore(
  source: string,
  filePath = topLevelFile,
): Promise<readonly (string | null)[]> {
  const results = await eslint.lintText(source, { filePath });
  return results.flatMap((result) => result.messages.map((message) => message.ruleId));
}

describe('[core-is-pure] lint rule for imports in packages/core', () => {
  // The first lint starts the TypeScript project service, which can take several seconds.
  const timeout = 60_000;

  it.each([
    'better-sqlite3',
    'pg',
    '@electric-sql/pglite',
    '@unlisted/db',
    'node:fs',
    'fs',
    'fs/promises',
    'child_process',
    'events',
  ])(
    'refuses an import of %s',
    async (name) => {
      const messages = await lintInCore(`import * as sample from '${name}';\nvoid sample;\n`);
      expect(messages).toEqual(['no-restricted-imports']);
    },
    timeout,
  );

  it.each(['node:fs', 'fs', 'pg', './ids.js'])(
    'refuses a dynamic import of %s',
    async (name) => {
      const messages = await lintInCore(`export const sample = import('${name}');\n`);
      expect(messages).toEqual(['no-restricted-syntax']);
    },
    timeout,
  );

  it(
    'refuses an inline type import',
    async () => {
      const messages = await lintInCore("export type Sample = import('pg').Pool;\n");
      expect(messages).toEqual(['no-restricted-syntax']);
    },
    timeout,
  );

  it.each([
    [topLevelFile, '../../db/src/index.js'],
    [topLevelFile, '../../../apps/server/src/compose.js'],
    [nestedFile, '../../../db/src/index.js'],
    [nestedFile, './../../../db/src/index.js'],
  ])(
    'refuses, in %s, the relative path %s into another package',
    async (filePath, name) => {
      const source = `import * as sample from '${name}';\nvoid sample;\n`;
      expect(await lintInCore(source, filePath)).toEqual(['no-restricted-imports']);
    },
    timeout,
  );

  it.each([
    [topLevelFile, './sample.js'],
    [topLevelFile, './events/events.js'],
    [nestedFile, '../events/events.js'],
    [nestedFile, '../ids.js'],
  ])(
    'still allows, in %s, an import of %s from within the package',
    async (filePath, name) => {
      const source = `import * as sample from '${name}';\nvoid sample;\n`;
      expect(await lintInCore(source, filePath)).toEqual([]);
    },
    timeout,
  );
});
