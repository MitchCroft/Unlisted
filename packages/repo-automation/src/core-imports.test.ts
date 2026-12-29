import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// The type-aware parser only accepts files that belong to a project, so the sample source stands in
// for files that exist: one directly in src and one in a folder below it. Nothing is written to them.
const topLevelFile = fileURLToPath(new URL('../../core/src/index.ts', import.meta.url));
const nestedFile = fileURLToPath(new URL('../../core/src/access/authorise.ts', import.meta.url));

const purityRules = [
  'no-restricted-imports',
  'no-restricted-syntax',
  'no-restricted-globals',
  'no-restricted-properties',
  'no-undef',
  'no-eval',
  'no-new-func',
];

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

/** The texts, rather than the rule names, that linting the source in packages/core/src reports. */
async function messagesInCore(source: string): Promise<readonly string[]> {
  const results = await eslint.lintText(source, { filePath: topLevelFile });
  return results.flatMap((result) => result.messages.map((message) => message.message));
}

/**
 * Lints the source with the purity rules that the repository's config gives to a path in
 * packages/core/src. The file need not exist, so this reaches folder depths core does not use yet.
 */
async function lintAsCorePath(path: string, source: string): Promise<readonly (string | null)[]> {
  const config = await eslint.calculateConfigForFile(`packages/core/src/${path}`);
  const rules = Object.fromEntries(
    Object.entries(config?.rules ?? {}).filter(([ruleId]) => purityRules.includes(ruleId)),
  );
  return new Linter().verify(source, { rules }).map((message) => message.ruleId);
}

describe('[core-is-pure] lint rule for imports in packages/core', () => {
  // The first lint starts the TypeScript project service, which can take several seconds.
  const timeout = 60_000;

  it.each([
    'better-sqlite3',
    'pg',
    '@electric-sql/pglite',
    '@unlisted/db',
    '@unlisted/auth-local',
    '@unlisted/testing',
    'a-package-nobody-has-named',
    '#subpath',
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
    [topLevelFile, './/../../db/src/index.js'],
    [topLevelFile, '.././../db/src/index.js'],
    [topLevelFile, '..'],
    [topLevelFile, './access/../../../testing/src/index.js'],
    [topLevelFile, './access/./../../../testing/src/index.js'],
    [nestedFile, '../events/../../../testing/src/index.js'],
    [topLevelFile, '..\\..\\testing\\src\\index.js'],
    [topLevelFile, './access\\..\\..\\..\\testing\\src\\index.js'],
    [topLevelFile, '/srv/unlisted/packages/testing/src/index.js'],
    [topLevelFile, 'C:/unlisted/packages/testing/src/index.js'],
    [topLevelFile, 'C:\\unlisted\\packages\\testing\\src\\index.js'],
    [topLevelFile, 'file:///srv/unlisted/packages/testing/src/index.js'],
    [topLevelFile, '.hidden'],
    [topLevelFile, '..a/x'],
    [topLevelFile, '.../x'],
  ])(
    'refuses, in %s, the path %s, which does not stay within the package',
    async (filePath, name) => {
      // As JSON, so that a backslash in the path is still one in the source.
      const source = `import * as sample from ${JSON.stringify(name)};\nvoid sample;\n`;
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

  it.each([
    'process.env',
    "process.getBuiltinModule('fs')",
    "Buffer.from('sample')",
    "fetch('https://example.org')",
    "require('fs')",
    'global',
    'typeof process',
    "console.log('sample')",
    'performance.now()',
    'crypto.randomUUID()',
    "setTimeout('sample', 1)",
    'setInterval',
    'setImmediate',
    'window',
    'document',
  ])(
    'refuses the global in %s, and says why',
    async (expression) => {
      const source = `export const sample: unknown = ${expression};\n`;
      expect(new Set(await lintInCore(source))).toEqual(
        new Set(['no-undef', 'no-restricted-globals']),
      );
      expect(await messagesInCore(source)).toContainEqual(
        expect.stringMatching(/packages\/core must stay pure.*Add a port instead\./),
      );
    },
    timeout,
  );

  it.each(['WebSocket', '__dirname', 'aNameNobodyDefined'])(
    'refuses %s, which has no message of its own',
    async (expression) => {
      expect(await lintInCore(`export const sample: unknown = ${expression};\n`)).toEqual([
        'no-undef',
      ]);
    },
    timeout,
  );

  it.each(['globalThis.process', "globalThis['fetch']"])(
    'refuses the global object in %s',
    async (expression) => {
      expect(await lintInCore(`export const sample: unknown = ${expression};\n`)).toEqual([
        'no-restricted-globals',
      ]);
    },
    timeout,
  );

  it(
    'refuses a type that only Node declares',
    async () => {
      expect(await lintInCore('export type Sample = Buffer;\n')).toEqual(['no-undef']);
    },
    timeout,
  );

  it(
    'still allows the globals and types of the language itself',
    async () => {
      const source = [
        'export type Sample = Readonly<Record<string, Promise<Date>>>;',
        'export const sample: ReadonlyMap<string, number> = new Map([["a", Math.max(1, 2)]]);',
        '',
      ].join('\n');
      expect(await lintInCore(source)).toEqual([]);
    },
    timeout,
  );

  it.each(['none.tsx', 'none.mts', 'none.cts', 'a/none.tsx', 'a/b/none.mts', 'a/b/c/none.cts'])(
    'applies the rules to %s',
    async (path) => {
      expect(await lintAsCorePath(path, "import 'fs';\n")).toEqual(['no-restricted-imports']);
      expect(await lintAsCorePath(path, "void import('pg');\n")).toEqual(['no-restricted-syntax']);
      expect(await lintAsCorePath(path, 'void process.env;\n')).toEqual([
        'no-restricted-globals',
        'no-undef',
      ]);
      expect(await lintAsCorePath(path, 'void WebSocket;\n')).toEqual(['no-undef']);
      expect(await lintAsCorePath(path, 'void globalThis;\n')).toEqual(['no-restricted-globals']);
      expect(await lintAsCorePath(path, 'void Date.now();\n')).toEqual([
        'no-restricted-properties',
      ]);
      expect(await lintAsCorePath(path, 'void new Date();\n')).toEqual(['no-restricted-syntax']);
      expect(await lintAsCorePath(path, "eval('1');\n")).toEqual(['no-eval']);
      expect(await lintAsCorePath(path, "void new Function('1');\n")).toEqual(['no-new-func']);
    },
    timeout,
  );

  it.each(['none.test.ts', 'a/none.test.tsx', 'a/none.test.mts', 'a/b/none.test.cts'])(
    'leaves the test file %s free to import the test tools',
    async (path) => {
      expect(await lintAsCorePath(path, "import '@unlisted/testing';\n")).toEqual([]);
      expect(await lintAsCorePath(path, 'void Date.now();\n')).toEqual([]);
    },
    timeout,
  );

  // Each depth has its own entry in the config, and the last one also covers everything deeper.
  it.each([
    ['none.ts', 0],
    ['a/none.ts', 1],
    ['a/b/none.ts', 2],
    ['a/b/c/none.ts', 3],
  ])(
    'applies the rules to %s, where a path may go up %i folders and no more',
    async (path, depth) => {
      const importOf = (name: string): string => `import '${name}';\n`;
      const highestLegal = depth === 0 ? './sample.js' : `${'../'.repeat(depth)}sample.js`;

      expect(await lintAsCorePath(path, importOf(highestLegal))).toEqual([]);
      expect(await lintAsCorePath(path, importOf(`${'../'.repeat(depth + 1)}sample.js`))).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintAsCorePath(path, importOf('fs'))).toEqual(['no-restricted-imports']);
      expect(await lintAsCorePath(path, "void import('pg');\n")).toEqual(['no-restricted-syntax']);
    },
    timeout,
  );

  it(
    'keeps the rules, at the strictness of the third folder, for files deeper than that',
    async () => {
      const path = 'a/b/c/d/none.ts';
      expect(await lintAsCorePath(path, "import '../../../sample.js';\n")).toEqual([]);
      expect(await lintAsCorePath(path, "import '../../../../../db/src/index.js';\n")).toEqual([
        'no-restricted-imports',
      ]);
      expect(await lintAsCorePath(path, "void import('pg');\n")).toEqual(['no-restricted-syntax']);
    },
    timeout,
  );
});

describe('[core-is-pure] lint rule for the clock, random numbers and eval in packages/core', () => {
  const timeout = 60_000;

  it.each([
    ['Date.now()', 'no-restricted-properties'],
    ["Date['now']()", 'no-restricted-properties'],
    ['Date.now', 'no-restricted-properties'],
    ['Date()', 'no-restricted-syntax'],
    // Called without `new`, Date ignores its arguments and returns the current time.
    ['Date(0)', 'no-restricted-syntax'],
    ['new Date()', 'no-restricted-syntax'],
    ['new Date', 'no-restricted-syntax'],
    ['new Date().getTime()', 'no-restricted-syntax'],
    ['Temporal.Now.instant()', 'no-restricted-properties'],
    // A spread can turn out to be empty.
    ['new Date(...[])', 'no-restricted-syntax'],
    ['Date.call(null)', 'no-restricted-properties'],
    ['Date.apply(null)', 'no-restricted-properties'],
    ['Date.bind(null)', 'no-restricted-properties'],
    // Without an argument, these format the current time.
    ["new Intl.DateTimeFormat('en').format()", 'no-restricted-syntax'],
    ["new Intl.DateTimeFormat('en').formatToParts()", 'no-restricted-syntax'],
    // The clock can also be read through another name for Date.
    ['class extends Date {}', 'no-restricted-syntax'],
    ['Reflect.construct(Date, [])', 'no-restricted-syntax'],
    ['Reflect.apply(Date, null, [])', 'no-restricted-syntax'],
  ])(
    'refuses the system clock in %s, and names the port to use',
    async (expression, rule) => {
      const source = `export const sample: unknown = ${expression};\n`;
      expect(await lintInCore(source)).toEqual([rule]);
      expect(await messagesInCore(source)).toEqual([expect.stringContaining('Clock port')]);
    },
    timeout,
  );

  it.each([
    'const D = Date;\nexport const sample = new D();\n',
    'export class T extends Date {}\n',
  ])(
    'refuses another name for Date: %s',
    async (source) => {
      expect(await lintInCore(source)).toEqual(['no-restricted-syntax']);
      expect(await messagesInCore(source)).toEqual([expect.stringContaining('Clock port')]);
    },
    timeout,
  );

  it.each(['Math.random()', "Math['random']()", 'Math.random'])(
    'refuses the random number in %s, and says to use a port',
    async (expression) => {
      const source = `export const sample: unknown = ${expression};\n`;
      expect(await lintInCore(source)).toEqual(['no-restricted-properties']);
      expect(await messagesInCore(source)).toEqual([expect.stringContaining('port')]);
    },
    timeout,
  );

  it.each(['export const { now } = Date;\n', 'export const { random: sample } = Math;\n'])(
    'refuses taking the function out first: %s',
    async (source) => {
      expect(await lintInCore(source)).toEqual(['no-restricted-properties']);
    },
    timeout,
  );

  it.each(['import.meta.dirname', 'import.meta.url', 'import.meta'])(
    'refuses %s',
    async (expression) => {
      expect(await lintInCore(`export const sample: unknown = ${expression};\n`)).toEqual([
        'no-restricted-syntax',
      ]);
    },
    timeout,
  );

  it.each([
    ["eval('process')", 'no-eval'],
    ["(0, eval)('process')", 'no-eval'],
    ["new Function('return process')", 'no-new-func'],
    ["Function('return process')", 'no-new-func'],
  ])(
    'refuses running text as code in %s',
    async (expression, rule) => {
      expect(await lintInCore(`export const sample: unknown = ${expression};\n`)).toEqual([rule]);
    },
    timeout,
  );

  it.each([
    'export const sample = new Date(0);\n',
    "export const sample = new Date('2026-12-29T00:00:00Z');\n",
    'export const sample = (value: number): Date => new Date(value);\n',
    'export const sample = (value: unknown): boolean => value instanceof Date;\n',
    "export const sample = Date.parse('2026-12-29T00:00:00Z') + Date.UTC(2026, 11, 29);\n",
    'export const sample = (clock: { now(): Date }): Date => clock.now();\n',
    'export type Sample = Date;\n',
    "export const sample = (at: Date): string => new Intl.DateTimeFormat('en').format(at);\n",
    "export const sample = (at: Date): unknown => new Intl.DateTimeFormat('en').formatToParts(at);\n",
    'export const sample = (rest: [number]): Date => new Date(2026, ...rest);\n',
    'export const { UTC: sample } = Date;\n',
    'export class Sample extends Map<string, Date> {}\n',
    'export const sample: unknown = Reflect.construct(Map, []);\n',
    'export const sample = Math.floor(1.5);\n',
    'export class Sample { readonly made = new.target; }\n',
  ])(
    'still allows %s',
    async (source) => {
      expect(await lintInCore(source)).toEqual([]);
    },
    timeout,
  );
});
