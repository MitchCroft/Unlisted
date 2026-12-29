import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// The type-aware parser only accepts files that belong to a project, so the sample source stands in
// for files that exist, one in each app. Nothing is written to them.
const serverFile = fileURLToPath(new URL('../../../apps/server/src/compose.ts', import.meta.url));
const webFile = fileURLToPath(new URL('../../../apps/web/src/App.tsx', import.meta.url));

const importRules = [
  'no-restricted-imports',
  'no-restricted-syntax',
  '@typescript-eslint/no-require-imports',
];

const eslint = new ESLint({
  cwd: repoRoot,
  ruleFilter: ({ ruleId }) => importRules.includes(ruleId),
});

/** Lints the source as if it were a file in one of the apps, with the repository's own config. */
async function lintInApp(
  source: string,
  filePath = serverFile,
): Promise<readonly (string | null)[]> {
  const results = await eslint.lintText(source, { filePath });
  return results.flatMap((result) => result.messages.map((message) => message.ruleId));
}

describe('[subprocess-only-in-adapter] lint rule for child_process in the apps', () => {
  // The first lint starts the TypeScript project service, which can take several seconds.
  const timeout = 60_000;

  const names = ['child_process', 'node:child_process'];

  it.each(
    names.flatMap((name) => [
      { app: 'the server', filePath: serverFile, name },
      { app: 'the web app', filePath: webFile, name },
    ]),
  )(
    'refuses, in $app, a static import, a re-export and a dynamic import of $name',
    async ({ filePath, name }) => {
      expect(await lintInApp(`import * as s from '${name}';\nvoid s;\n`, filePath)).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintInApp(`export * from '${name}';\n`, filePath)).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintInApp(`export const s = import('${name}');\n`, filePath)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each(names)(
    'refuses a dynamic import of %s written as a template string',
    async (name) => {
      expect(await lintInApp(`export const s = import(\`${name}\`);\n`)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each(names)(
    'refuses an inline type import of %s',
    async (name) => {
      expect(await lintInApp(`export type S = import('${name}').ChildProcess;\n`)).toEqual([
        'no-restricted-syntax',
      ]);
      expect(await lintInApp(`export type S = typeof import('${name}');\n`)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each(names)(
    'refuses loading %s without an import',
    async (name) => {
      expect(await lintInApp(`export const s = process.getBuiltinModule('${name}');\n`)).toEqual([
        'no-restricted-syntax',
      ]);
      expect(await lintInApp(`export const s: unknown = require('${name}');\n`)).toEqual([
        '@typescript-eslint/no-require-imports',
      ]);
    },
    timeout,
  );

  it.each([
    "export const s = import('./config.js');\n",
    "export const s = import('node:fs');\n",
    "export const s = import('./child_process_status.js');\n",
    "export type S = import('node:fs').Stats;\n",
    "import * as s from 'node:fs';\nvoid s;\n",
  ])(
    'still allows other modules: %s',
    async (source) => {
      expect(await lintInApp(source)).toEqual([]);
    },
    timeout,
  );
});
