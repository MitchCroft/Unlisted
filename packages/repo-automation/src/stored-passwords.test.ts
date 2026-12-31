import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: fileURLToPath(new URL('../../../', import.meta.url)) });

/** Lints with the rules for syntax that the repository's config gives to a path, which need not exist. */
async function problemsIn(path: string, source: string): Promise<number> {
  const config = await eslint.calculateConfigForFile(path);
  const rule = config?.rules?.['no-restricted-syntax'];
  if (rule === undefined) return 0;
  const messages = new Linter().verify(source, { rules: { 'no-restricted-syntax': rule } });
  expect(messages.filter(({ fatal }) => fatal === true)).toEqual([]);
  return messages.length;
}

const READING = [
  "import { CredentialReader } from '@unlisted/core';",
  "import { CredentialReader as Other } from '@unlisted/core';",
  "export { AesGcmSecretBox } from '../infrastructure/aes-gcm-secret-box.js';",
  'export const read = (container) => container.secretBox;',
  "export const read = (container) => container['secretBox'];",
  'export const install = (app, { secretBox }) => app;',
  'export const read = (stored) => stored.sealedSecret;',
  'export const read = (container) => container.credentialRepository;',
];
const REVEALING = 'export const show = (secret) => secret.reveal();';

// The first use reads the whole config, which can take several seconds.
const timeout = 60_000;

describe('[isolation-rule-6] lint rule that keeps stored passwords away from what answers requests', () => {
  it.each(READING)(
    'refuses %s',
    async (source) => {
      for (const path of [
        'apps/server/src/mailbox/mailbox-routes.ts',
        'apps/server/src/people/people-routes.ts',
        'apps/server/src/new-feature/new-routes.ts',
        'apps/server/src/app.ts',
      ]) {
        expect(await problemsIn(path, source), path).toBeGreaterThan(0);
      }
    },
    timeout,
  );

  it(
    'refuses to make a password readable, except where somebody signs in or a program needs it',
    async () => {
      expect(await problemsIn('apps/server/src/mailbox/mailbox-routes.ts', REVEALING)).toBe(1);
      expect(await problemsIn('apps/server/src/new-feature/new-routes.ts', REVEALING)).toBe(1);
      expect(await problemsIn('apps/server/src/auth/sign-in-cookies.ts', REVEALING)).toBe(0);
    },
    timeout,
  );

  it(
    'leaves the files that put the app together and the tests alone',
    async () => {
      for (const path of [
        'apps/server/src/compose.ts',
        'apps/server/src/start-server.ts',
        'apps/server/src/infrastructure/aes-gcm-secret-box.ts',
        'apps/server/src/mailbox/mailbox-routes.test.ts',
        'apps/server/src/http/isolation/stored.test-helper.ts',
      ]) {
        for (const source of READING) expect(await problemsIn(path, source), path).toBe(0);
      }
    },
    timeout,
  );

  it(
    'still refuses to start a program there',
    async () => {
      const source = "export const s = import('node:child_process');";
      expect(await problemsIn('apps/server/src/mailbox/mailbox-routes.ts', source)).toBe(1);
      expect(await problemsIn('apps/server/src/auth/sign-in-routes.ts', source)).toBe(1);
      expect(await problemsIn('apps/server/src/compose.ts', source)).toBe(1);
    },
    timeout,
  );
});
