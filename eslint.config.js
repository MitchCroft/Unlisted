import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

const coreIsPureMessage =
  'packages/core must stay pure: no Node, framework or database imports. Add a port instead.';

/** The packages that packages/core may import. Empty on purpose: add one only if core needs it. */
const packagesAllowedInCore = [];

/** Matches every import that is neither a relative path with forward slashes nor an allowed package. */
const notAllowedInCore = `^(?!${[
  '\\.{1,2}(?:/|$)',
  ...packagesAllowedInCore.map((name) => `${name.replaceAll('.', '\\.')}$`),
].join('|')})|\\\\`;

const subprocessMessage = 'Only packages/upstream-adapter may start subprocesses.';

/** An esquery test for the names of the subprocess module, with and without the `node:` prefix. */
const isSubprocessModule = '/^(node:)?child_process$/';

/**
 * The purity rules for the TypeScript files in the folders that match `folders`, which are `depth`
 * folders below packages/core/src. The depth decides how many `../` a relative path needs to leave
 * src.
 */
function coreIsPure(folders, depth) {
  return {
    files: [`packages/core/src/${folders}*.{ts,tsx,mts,cts}`],
    ignores: ['**/*.test.{ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: notAllowedInCore, message: coreIsPureMessage },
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
      // ESLint knows the globals of the JavaScript language, and this config declares no others for
      // core, so this refuses everything that Node or a browser adds, such as `process` and `fetch`.
      'no-undef': ['error', { typeof: true }],
      'no-restricted-globals': ['error', { name: 'globalThis', message: coreIsPureMessage }],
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
  coreIsPure('**/', 3),
  coreIsPure('*/*/', 2),
  coreIsPure('*/', 1),
  coreIsPure('', 0),
  // Only the adapter may know about upstream's command line, environment and state shape.
  {
    files: ['apps/**/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['child_process', 'node:child_process'].map((name) => ({
            name,
            message: subprocessMessage,
          })),
        },
      ],
      // no-restricted-imports only looks at static imports. The other forms are matched by module
      // name, because the apps may want other dynamic imports.
      'no-restricted-syntax': [
        'error',
        ...[
          `ImportExpression[source.value=${isSubprocessModule}]`,
          `ImportExpression > TemplateLiteral.source > TemplateElement[value.cooked=${isSubprocessModule}]`,
          `TSImportType[source.value=${isSubprocessModule}]`,
          `CallExpression[callee.property.name='getBuiltinModule'][arguments.0.value=${isSubprocessModule}]`,
        ].map((selector) => ({ selector, message: subprocessMessage })),
      ],
    },
  },
  prettier,
);
