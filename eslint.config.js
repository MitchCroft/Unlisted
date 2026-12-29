import { builtinModules } from 'node:module';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

const coreIsPureMessage =
  'packages/core must stay pure: no Node, framework or database imports. Add a port instead.';

/**
 * The import rules for the files in packages/core/src that match `glob`, which sit `depth` folders
 * below src. The depth decides how many `../` a relative path needs to leave src.
 */
function coreIsPure(glob, depth) {
  return {
    files: [`packages/core/src/${glob}`],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          // Exact names, not patterns: a pattern `events` would also refuse core's own
          // `./events/events.js`. The `node:` forms are covered by the pattern below.
          paths: builtinModules
            .filter((name) => !name.startsWith('node:'))
            .map((name) => ({ name, message: coreIsPureMessage })),
          patterns: [
            {
              group: [
                'node:*',
                'fastify',
                'react',
                'react-dom',
                'drizzle-orm*',
                'better-sqlite3',
                'pg',
                '@electric-sql/pglite',
              ],
              message: coreIsPureMessage,
            },
            {
              group: [
                '@unlisted/db',
                '@unlisted/upstream-adapter',
                '@unlisted/server',
                '@unlisted/web',
              ],
              message: 'packages/core must not depend on other workspace packages.',
            },
            {
              regex: `^(?:\\./+)*(?:\\.\\.(?:/+|$)(?:\\./+)*){${String(depth + 1)}}`,
              message: 'packages/core must not reach outside its own src folder.',
            },
            {
              // A `..` after a folder name, as in `./access/../../../db`, would get past the count.
              regex: '(?:^|/)(?!\\.{1,2}/)[^/]+/(?:.*/)?\\.\\.(?:/|$)',
              message: 'Write the path without going into a folder and back out of it.',
            },
          ],
        },
      ],
      // no-restricted-imports only looks at static imports, so the other two forms are refused whole.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression, TSImportType',
          message: 'packages/core must use static imports, so that lint can check them.',
        },
      ],
    },
  };
}

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'fixtures/**', 'tools/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: false }],
    },
  },
  {
    files: ['**/*.js', '**/*.config.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  // Architecture boundary: the core package is pure. It may not depend on frameworks, the
  // filesystem, the network or any other workspace package except test fakes. The first entry covers
  // files three folders down and deeper; the later ones override it nearer the top. A file more than
  // three folders down may still go up only three, which is stricter than it needs to be: add an
  // entry for that depth if core ever has one.
  coreIsPure('**/*.ts', 3),
  coreIsPure('*/*/*.ts', 2),
  coreIsPure('*/*.ts', 1),
  coreIsPure('*.ts', 0),
  // Only the adapter may know about upstream's command line, environment and state shape.
  {
    files: ['apps/**/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'node:child_process',
              message: 'Only packages/upstream-adapter may start subprocesses.',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
