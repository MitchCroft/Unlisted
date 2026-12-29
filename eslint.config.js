import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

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
  // filesystem, the network or any other workspace package except test fakes.
  {
    files: ['packages/core/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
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
              message:
                'packages/core must stay pure: no Node, framework or database imports. Add a port instead.',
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
          ],
        },
      ],
    },
  },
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
