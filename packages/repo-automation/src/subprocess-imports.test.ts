import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// The type-aware parser only accepts files that belong to a project, so the sample source stands in
// for files that exist. Nothing is written to them.
const serverFile = fileURLToPath(new URL('../../../apps/server/src/compose.ts', import.meta.url));
const webFile = fileURLToPath(new URL('../../../apps/web/src/App.tsx', import.meta.url));
const serverTestFile = fileURLToPath(
  new URL('../../../apps/server/src/app.test.ts', import.meta.url),
);
const testingFile = fileURLToPath(
  new URL('../../testing/src/fake-access-repository.ts', import.meta.url),
);
const automationFile = fileURLToPath(new URL('./cli.ts', import.meta.url));
const databaseTestFile = fileURLToPath(new URL('../../db/src/sqlite.test.ts', import.meta.url));

const importRules = [
  'no-restricted-imports',
  'no-restricted-syntax',
  '@typescript-eslint/no-require-imports',
];

const eslint = new ESLint({
  cwd: repoRoot,
  ruleFilter: ({ ruleId }) => importRules.includes(ruleId),
});

/** Lints the source as if it were the file at `filePath`, with the repository's own config. */
async function lintAsFile(
  source: string,
  filePath = serverFile,
): Promise<readonly (string | null)[]> {
  const results = await eslint.lintText(source, { filePath });
  return results.flatMap((result) => result.messages.map((message) => message.ruleId));
}

/**
 * Lints the source with the import rules that the repository's config gives to a path. The file need
 * not exist, so this reaches packages and file types the repository does not have yet.
 */
async function lintAsPath(path: string, source: string): Promise<readonly (string | null)[]> {
  const config = await eslint.calculateConfigForFile(path);
  const rules = Object.fromEntries(
    Object.entries(config?.rules ?? {}).filter(
      ([ruleId]) => ruleId === 'no-restricted-imports' || ruleId === 'no-restricted-syntax',
    ),
  );
  return new Linter().verify(source, { rules }).map((message) => message.ruleId);
}

// The first lint starts the TypeScript project service, which can take several seconds.
const timeout = 60_000;

const names = ['child_process', 'node:child_process'];

describe('[subprocess-only-in-adapter] lint rule for child_process in the apps', () => {
  it.each(
    names.flatMap((name) => [
      { app: 'the server', filePath: serverFile, name },
      { app: 'the web app', filePath: webFile, name },
    ]),
  )(
    'refuses, in $app, a static import, a re-export and a dynamic import of $name',
    async ({ filePath, name }) => {
      expect(await lintAsFile(`import * as s from '${name}';\nvoid s;\n`, filePath)).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintAsFile(`export * from '${name}';\n`, filePath)).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintAsFile(`export const s = import('${name}');\n`, filePath)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each(names)(
    'refuses a dynamic import of %s written as a template string',
    async (name) => {
      expect(await lintAsFile(`export const s = import(\`${name}\`);\n`)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each(names)(
    'refuses an inline type import of %s',
    async (name) => {
      expect(await lintAsFile(`export type S = import('${name}').ChildProcess;\n`)).toEqual([
        'no-restricted-syntax',
      ]);
      expect(await lintAsFile(`export type S = typeof import('${name}');\n`)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each(names)(
    'refuses loading %s without an import',
    async (name) => {
      expect(await lintAsFile(`export const s = process.getBuiltinModule('${name}');\n`)).toEqual([
        'no-restricted-syntax',
      ]);
      expect(await lintAsFile(`export const s: unknown = require('${name}');\n`)).toEqual([
        '@typescript-eslint/no-require-imports',
      ]);
      for (const argument of [`'${name}'`, `\`${name}\``, `'${name}' as const`]) {
        expect(
          await lintAsFile(`export const s: unknown = module.require(${argument});\n`),
        ).toEqual(['no-restricted-syntax']);
      }
    },
    timeout,
  );

  it.each(names)(
    'refuses a dynamic import of %s with a type assertion',
    async (name) => {
      expect(await lintAsFile(`export const s = import('${name}' as const);\n`)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  // These load any module by name, so they are refused whatever they are asked for.
  it.each([
    "import { createRequire } from 'node:module';\nexport { createRequire as r };\n",
    "import { createRequire as load } from 'node:module';\nvoid load;\n",
    "import * as m from 'node:module';\nexport const r = m.createRequire(import.meta.url);\n",
    "import { getBuiltinModule as load } from 'node:process';\nvoid load;\n",
    "import { 'getBuiltinModule' as load } from 'node:process';\nvoid load;\n",
    "import { 'createRequire' as load } from 'node:module';\nvoid load;\n",
    "export { 'createRequire' as load } from 'node:module';\n",
    'export const s = process.getBuiltinModule(`node:child_process`);\n',
    "export const s = process.getBuiltinModule.call(process, 'node:child_process');\n",
    "export const s = process.getBuiltinModule('node:fs');\n",
    'export const { getBuiltinModule: load } = process;\n',
  ])(
    'refuses a way to load modules that lint cannot follow: %s',
    async (source) => {
      const messages = await lintAsFile(source);
      expect(new Set(messages)).toEqual(new Set(['no-restricted-syntax']));
    },
    timeout,
  );

  it(
    'refuses child_process in the test files of the apps too',
    async () => {
      expect(
        await lintAsFile("import * as s from 'node:child_process';\nvoid s;\n", serverTestFile),
      ).toEqual(['no-restricted-imports']);
    },
    timeout,
  );

  it.each([
    "export const s = import('./config.js');\n",
    "export const s = import('node:fs');\n",
    "export const s = import('./child_process_status.js');\n",
    "export const s = import('child_process_status');\n",
    "export const s = import('node:child_process_status');\n",
    "export const s: unknown = module.require('./child_process_status.js');\n",
    "export type S = import('node:fs').Stats;\n",
    "import * as s from 'node:fs';\nvoid s;\n",
  ])(
    'still allows other modules: %s',
    async (source) => {
      expect(await lintAsFile(source)).toEqual([]);
    },
    timeout,
  );
});

describe('[subprocess-only-in-adapter] lint rule for child_process in every package and file type', () => {
  const staticImport = "import * as s from 'node:child_process';\nvoid s;\n";
  const dynamicImport = "export const s = import('node:child_process');\n";
  const builtinLookup = "export const s = process.getBuiltinModule('node:child_process');\n";

  it.each([
    ['packages/testing', testingFile],
    ['packages/repo-automation', automationFile],
  ])(
    'refuses child_process in %s',
    async (_name, filePath) => {
      expect(await lintAsFile(staticImport, filePath)).toEqual(['no-restricted-imports']);
      expect(await lintAsFile(dynamicImport, filePath)).toEqual(['no-restricted-syntax']);
      expect(await lintAsFile(builtinLookup, filePath)).toEqual(['no-restricted-syntax']);
    },
    timeout,
  );

  it.each([
    'packages/not-written-yet/src/index.ts',
    'packages/not-written-yet/src/deeper/down/index.ts',
    'packages/not-written-yet/src/view.tsx',
    'packages/not-written-yet/src/index.mts',
    'packages/not-written-yet/src/index.cts',
    'packages/db/src/test-support.ts',
    'packages/not-written-yet/src/start.test-helper.ts',
    // Vitest runs only `*.test.ts` in the packages, so these would be ordinary code that never runs.
    'packages/not-written-yet/src/start.test.tsx',
    'packages/not-written-yet/src/start.test.mts',
    'packages/not-written-yet/src/start.test.cts',
    'apps/server/src/worker.mts',
    'apps/server/src/worker.cts',
    'apps/server/src/worker.test.mts',
    'apps/not-written-yet/src/index.ts',
  ])(
    'refuses child_process in %s, whether or not the file exists',
    async (path) => {
      expect(await lintAsPath(path, staticImport)).toEqual(['no-restricted-imports']);
      expect(await lintAsPath(path, dynamicImport)).toEqual(['no-restricted-syntax']);
      expect(await lintAsPath(path, builtinLookup)).toEqual(['no-restricted-syntax']);
    },
    timeout,
  );

  // Tests may start this repository's own code as separate processes. Lint cannot tell what a test
  // starts, so review has to.
  it(
    'allows child_process in the test files of the packages',
    async () => {
      expect(await lintAsFile(staticImport, databaseTestFile)).toEqual([]);
      expect(await lintAsFile(dynamicImport, databaseTestFile)).toEqual([]);
      expect(await lintAsPath('packages/not-written-yet/src/start.test.ts', staticImport)).toEqual(
        [],
      );
    },
    timeout,
  );
});

/**
 * A second copy of the list in eslint.config.js, on purpose. Whatever is in it could start upstream
 * without the sandbox, so a file that is added needs a look by whoever reviews the change.
 */
const MAY_START_PROCESSES = [
  // Starts the job, with the command that it is given.
  'mcp/json-rpc-process.ts',
  // Starts the check of the sandbox, and the scripts that ask upstream something for research.
  'sandbox/run-to-end.ts',
  // Starts upstream's own commands through the launcher, for tests.
  'person.test-helper.ts',
  // Start programs with and without the launcher, to compare what they can do.
  'sandbox/sandbox-for-tests.test-helper.ts',
  'sandbox/sandbox-runs.test-helper.ts',
  // Start something else than upstream.
  'install/installed-version.test.ts',
  'jurisdictions/probe-network.test.ts',
  'state/state-file.test.ts',
  'without-network.test.ts',
];

/** The tests that start something without the launcher, or with a changed command for it. */
const MAY_GO_PAST_THE_LAUNCHER = [
  // Sets variables that the app refuses, and then starts the launcher.
  'person.test-helper.ts',
  // The launcher itself, with and without its limits, and on what looks like another system.
  'sandbox/launcher.test.ts',
  'sandbox/check.test.ts',
  'sandbox/run-to-end.test.ts',
  'sandbox/sandbox-runs.test-helper.ts',
  'mcp/sandboxed-jobs.test.ts',
  'gateway/sandboxed-gateway.test.ts',
  // A made-up server in the place of upstream.
  'mcp/client.test.ts',
  'mcp/scripted-server.test-helper.ts',
  'mcp/stand-in-upstream.test-helper.ts',
  // A made-up command in the place of one of upstream.
  'not-covered/upstream-commands.test.ts',
];

describe('[subprocess-only-in-adapter] the files of the upstream adapter that may start a process', () => {
  const folder = 'packages/upstream-adapter/src';
  const files = readdirSync(join(repoRoot, folder), { recursive: true, encoding: 'utf8' }).filter(
    (name) => /\.[mc]?tsx?$/.test(name),
  );
  const sourceOf = (name: string): string => readFileSync(join(repoRoot, folder, name), 'utf8');
  const staticImport = "import * as s from 'node:child_process';\nvoid s;\n";
  const dynamicImport = "export const s = import('node:child_process');\n";

  // `runToEnd` and the MCP client start only what the launcher's code made, as their types say. So a new
  // file can get past the launcher only with one of these helpers, or by a claim that the types do not check.
  it('are given another program only by the tests on the second list', () => {
    const helpers = /(any-command|sandbox-runs|stand-in-upstream)\.test-helper\.js'/;
    expect(files.filter((name) => helpers.test(sourceOf(name))).sort()).toEqual(
      [...MAY_GO_PAST_THE_LAUNCHER].sort(),
    );
    const claims = /\bas (unknown as )?(SandboxCommand|JobCommand)\b/;
    const claiming = files.filter((name) => claims.test(sourceOf(name)));
    expect(claiming).toEqual(['sandbox/any-command.test-helper.ts']);
  });

  it('are only those on the list, and all of them do', () => {
    const those = files.filter((name) => /(['"`])(node:)?child_process\1/.test(sourceOf(name)));
    // This one only writes a program for Node that does.
    expect(those.filter((name) => name !== 'mcp/scripted-server.test-helper.ts').sort()).toEqual(
      [...MAY_START_PROCESSES].sort(),
    );
  });

  it.each(MAY_START_PROCESSES)(
    'may be %s',
    async (name) => {
      expect(await lintAsPath(`${folder}/${name}`, staticImport)).toEqual([]);
      expect(await lintAsPath(`${folder}/${name}`, dynamicImport)).toEqual([]);
    },
    timeout,
  );

  it(
    'is no other file that is there',
    async () => {
      const others = files.filter((name) => !MAY_START_PROCESSES.includes(name));
      expect(others.length).toBeGreaterThan(50);
      const allowed: string[] = [];
      for (const name of others) {
        const found = await lintAsPath(`${folder}/${name}`, staticImport);
        if (!found.includes('no-restricted-imports')) allowed.push(name);
      }
      expect(allowed).toEqual([]);
    },
    timeout,
  );

  it.each([
    'new.ts',
    'new.mts',
    'new.test.ts',
    'new.test-helper.ts',
    'new/live-upstream.test.ts',
    'new/person.test-helper.ts',
    'new/deeper/run-to-end.ts',
    'mcp/new/json-rpc-process.ts',
  ])(
    'is no new one: %s',
    async (name) => {
      expect(await lintAsPath(`${folder}/${name}`, staticImport)).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintAsPath(`${folder}/${name}`, dynamicImport)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );
});
