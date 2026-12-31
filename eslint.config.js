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

/** The language has a system clock and random numbers of its own, so no-undef does not refuse them. */
const noClockMessage = 'packages/core must not read the system clock. Use the Clock port instead.';
const noRandomMessage =
  'packages/core must not make random values. Use the IdGenerator port, or add a port, instead.';

/**
 * The globals of Node and browsers that core is most likely to reach for. no-undef refuses every
 * one there is, but says only that the name is not defined, so these also get the reason.
 */
const hostGlobals = [
  'process',
  'Buffer',
  'global',
  'require',
  'window',
  'document',
  'console',
  'fetch',
  'crypto',
  'performance',
  'setTimeout',
  'setInterval',
  'setImmediate',
];

const subprocessMessage =
  'Only the files listed in eslint.config.js may start a process, so that upstream always runs in its sandbox.';

/**
 * The files of the upstream adapter that may start a process. What upstream runs in goes through
 * sandbox/launcher.py, and only these could go past it. Try not to add one: `runToEnd` and the MCP client
 * take nothing else than a command of the launcher. A test keeps a second copy of this list, and one of the
 * tests that may give them something else.
 */
const mayStartProcesses = [
  'mcp/json-rpc-process.ts',
  'sandbox/run-to-end.ts',
  'person.test-helper.ts',
  'sandbox/sandbox-for-tests.test-helper.ts',
  'sandbox/sandbox-runs.test-helper.ts',
  // These start something else than upstream.
  'install/installed-version.test.ts',
  'jurisdictions/probe-network.test.ts',
  'state/state-file.test.ts',
  'without-network.test.ts',
].map((name) => `packages/upstream-adapter/src/${name}`);

/** An esquery test for the names of the subprocess module, with and without the `node:` prefix. */
const isSubprocessModule = '/^(node:)?child_process$/';

/** The names of the functions that load any module by name, so that lint cannot follow them. */
const isModuleLoader = '/^(createRequire|getBuiltinModule)$/';

/** The rules that keep the subprocess module out of everything that may not start a process. */
const noSubprocesses = {
  'no-restricted-imports': [
    'error',
    {
      paths: ['child_process', 'node:child_process'].map((name) => ({
        name,
        message: subprocessMessage,
      })),
    },
  ],
  // no-restricted-imports only looks at static imports. The other forms are matched by module name,
  // because other dynamic imports are fine.
  'no-restricted-syntax': [
    'error',
    ...[
      `ImportExpression Literal[value=${isSubprocessModule}]`,
      `ImportExpression TemplateElement[value.cooked=${isSubprocessModule}]`,
      `TSImportType[source.value=${isSubprocessModule}]`,
      `CallExpression[callee.property.name='require'] Literal[value=${isSubprocessModule}]`,
      `CallExpression[callee.property.name='require'] TemplateElement[value.cooked=${isSubprocessModule}]`,
    ].map((selector) => ({ selector, message: subprocessMessage })),
    {
      // An import names the function twice, so only the name it has in its module is matched there.
      // The name can also be a string, as in `import { 'createRequire' as load }`.
      selector: `:not(ImportSpecifier) > Identifier[name=${isModuleLoader}], ImportSpecifier[imported.name=${isModuleLoader}], Literal[value=${isModuleLoader}]`,
      message: 'Use an import instead, so that lint can check which module is loaded.',
    },
  ],
};

/** What leads to the stored password of a mailbox or a channel, opened or still sealed. */
const LEADS_TO_PASSWORDS =
  '/^(CredentialReader|SecretBox|AesGcmSecretBox|secretBox|sealedSecret|credentialRepository|credentialRepositoryFor)$/';
const storedPasswords = {
  selector: `Identifier[name=${LEADS_TO_PASSWORDS}], Literal[value=${LEADS_TO_PASSWORDS}]`,
  message:
    'What answers a request must not get at stored passwords. Only a background job opens one: see composeWorker.',
};
const readablePassword = {
  selector: "MemberExpression[property.name='reveal'], MemberExpression[property.value='reveal']",
  message:
    'What answers a request must not make a password readable. Pass the Secret on, as Mailboxes does.',
};

/** A later entry for a rule replaces an earlier one, so this has the rules about processes in it as well. */
const noSubprocessesAnd = (...more) => ({
  ...noSubprocesses,
  'no-restricted-syntax': [...noSubprocesses['no-restricted-syntax'], ...more],
});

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
        {
          // Without `new`, Date ignores its arguments and always returns the current time. A spread
          // may turn out to be empty.
          selector:
            "NewExpression[callee.name='Date']:matches([arguments.length=0], [arguments.0.type='SpreadElement']), CallExpression[callee.name='Date']",
          message: noClockMessage,
        },
        {
          // The likely ways to give Date another name, which the other clock rules would not know.
          // They do not follow Date any further, such as into an object or a function's argument.
          selector:
            "VariableDeclarator[id.type='Identifier'][init.name='Date'], :matches(ClassDeclaration, ClassExpression)[superClass.name='Date'], CallExpression[callee.object.name='Reflect'][callee.property.name=/^(construct|apply)$/][arguments.0.name='Date']",
          message: `${noClockMessage} Use Date by its own name, so that lint can check it.`,
        },
        {
          selector:
            'CallExpression[callee.property.name=/^(format|formatToParts)$/][arguments.length=0]',
          message:
            'Without an argument, a date format uses the current time. Pass it a time from the Clock port.',
        },
        {
          selector: "MetaProperty[meta.name='import']",
          message:
            'packages/core must stay pure: import.meta describes where the code runs. Add a port instead.',
        },
      ],
      'no-restricted-properties': [
        'error',
        ...['now', 'call', 'apply', 'bind'].map((property) => ({
          object: 'Date',
          property,
          message: noClockMessage,
        })),
        { object: 'Temporal', property: 'Now', message: noClockMessage },
        { object: 'Math', property: 'random', message: noRandomMessage },
      ],
      // Lint cannot see into code that is held in a string.
      'no-eval': 'error',
      'no-new-func': 'error',
      // ESLint knows the globals of the JavaScript language, and this config declares no others for
      // core, so this refuses everything that Node or a browser adds, such as `process` and `fetch`.
      'no-undef': ['error', { typeof: true }],
      'no-restricted-globals': [
        'error',
        { name: 'globalThis', message: coreIsPureMessage },
        ...hostGlobals.map((name) => ({
          name,
          message:
            'packages/core must stay pure: the language does not define this, Node or a browser does. Add a port instead.',
        })),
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
  // Only the adapter may know about upstream's command line, environment and state shape. In the
  // apps this covers test files too, and in the adapter as well, because a test could start upstream
  // without its sandbox. In the other packages, tests may start this repository's own code as separate
  // processes: only `*.test.ts` is exempt, because Vitest runs no other name there. These entries come
  // before the core ones, which replace them with stricter settings for the same rules.
  {
    files: ['apps/**/src/**/*.{ts,tsx,mts,cts}'],
    rules: noSubprocesses,
  },
  // Everything of the server but what puts it together, so that a new folder with routes is in it too.
  {
    files: ['apps/server/src/**/*.{ts,tsx,mts,cts}'],
    ignores: [
      'apps/server/src/{compose,start-server,test-support}.ts',
      'apps/server/src/infrastructure/**',
      '**/*.{test,test-helper}.ts',
    ],
    rules: noSubprocessesAnd(storedPasswords, readablePassword),
  },
  {
    // Whoever signs in gets the secret of their own session.
    files: ['apps/server/src/auth/**/*.{ts,tsx,mts,cts}'],
    ignores: ['**/*.{test,test-helper}.ts'],
    rules: noSubprocessesAnd(storedPasswords),
  },
  {
    files: ['packages/**/src/**/*.{ts,tsx,mts,cts}'],
    ignores: ['packages/upstream-adapter/**', '**/*.test.ts'],
    rules: noSubprocesses,
  },
  {
    files: ['packages/upstream-adapter/src/**/*.{ts,tsx,mts,cts}'],
    ignores: mayStartProcesses,
    rules: noSubprocesses,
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
  prettier,
);
