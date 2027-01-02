import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The files that may name what switches practice mode, its table or its audit entries. Until the last part of
 * #371 is in, nobody can switch it on: no route, no setting and no command. So none of these is in an app, but
 * for the words with which the page "Who did what" shows an entry. A file that is added needs a look by whoever
 * reviews the change.
 */
const MAY_NAME_IT = [
  // The words of the two entries.
  'apps/web/src/audit/sentences-texts.ts',
  'packages/core/src/audit/audit-entry.ts',
  // The port. A claim of a job says what it does while practice mode is on.
  'packages/core/src/practice/practice-switch.ts',
  'packages/core/src/ports/job-repository.ts',
  // The table, the switch, and the claim that asks the table.
  'packages/db/src/jobs/job-row.ts',
  'packages/db/src/practice/index.ts',
  'packages/db/src/practice/postgres-practice-switch.ts',
  'packages/db/src/practice/practice-row.ts',
  'packages/db/src/practice/sqlite-practice-switch.ts',
  'packages/db/src/schema/postgres.ts',
  'packages/db/src/schema/sqlite.ts',
  // Only for tests.
  'packages/testing/src/fake-job-repository.ts',
  'packages/testing/src/fake-practice-switch.ts',
];
const NAMES = /PracticeSwitch\b|practiceMode\b|practice_mode|practice-mode-o/;

/** Every source file of the apps and packages but the tests, without what is installed or built. */
function sourceFiles(folder: string): readonly string[] {
  return readdirSync(join(repoRoot, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      return ['node_modules', 'dist', 'coverage'].includes(entry.name) ? [] : sourceFiles(path);
    }
    return /\.[mc]?[jt]sx?$/.test(entry.name) ? [path] : [];
  });
}
const isForTests = (path: string): boolean =>
  /\.test(-helper)?\.[jt]sx?$|-contract\.ts$|test-support\.ts$|-in-own-process\.ts$/.test(path);
const textOf = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');

describe('[practice-mode] the switch', () => {
  it('can be reached by no route, no setting and no command yet', () => {
    const files = [...sourceFiles('apps'), ...sourceFiles('packages')].filter(
      (path) => !isForTests(path),
    );
    // The search reaches the places where a mistake would count.
    expect(files).toContain('apps/server/src/compose.ts');
    expect(files).toContain('apps/server/src/config.ts');
    expect(files).toContain('apps/server/src/way-back/command.ts');
    expect(files).toContain('packages/core/src/http/index.ts');
    expect(files.filter((path) => NAMES.test(textOf(path))).sort()).toEqual(
      [...MAY_NAME_IT].sort(),
    );
  });
});
