import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const packageJson = JSON.parse(
  readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'),
) as { readonly scripts: Readonly<Record<string, string>> };

const scripts = Object.entries(packageJson.scripts);
const parts = scripts.filter(([name]) => name.startsWith('lint:'));
const isRest = ([, command]: readonly [string, string]): boolean => command.startsWith('eslint .');

/** What a script names after `eslint`, without the flags that it may have. */
const wordsOf = (command: string): readonly string[] =>
  command.split(' ').filter((word) => word !== 'eslint' && word !== '--ignore-pattern');

describe('Linting in parts [lint]', () => {
  it('runs every part, and fails when one of them does', () => {
    expect(packageJson.scripts['lint']).toBe(parts.map(([name]) => `npm run ${name}`).join(' && '));
  });

  // So a new app, package or folder is linted without anybody naming it.
  it('has one part for the whole repository that leaves out only what the others lint', () => {
    const [rest, ...more] = parts.filter(isRest);
    expect(more).toEqual([]);
    const elsewhere = parts.filter((part) => !isRest(part)).flatMap(([, it]) => wordsOf(it));
    expect(wordsOf(rest?.[1] ?? '')).toEqual(['.', ...elsewhere]);
    expect(elsewhere.length).toBeGreaterThan(0);
  });
});
