import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The files that may name `isMessageKeptFor`. It says yes for a disabled account too, so whoever asks it
 * instead of `authorise` lets a disabled account do something. A file that is added needs a look by
 * whoever reviews the change.
 */
const MAY_NAME_IT = [
  // Where it is written.
  'packages/core/src/access/authorise.ts',
  // Decides for whom a message is stored.
  'packages/core/src/events/raise-events.ts',
  // This list.
  'packages/repo-automation/src/kept-messages.test.ts',
];
const ITS_TESTS = 'packages/core/src/events/raise-events.test.ts';

/** Every source file of the apps and packages, without what is installed or built. */
function sourceFiles(folder: string): readonly string[] {
  return readdirSync(join(repoRoot, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      return ['node_modules', 'dist', 'coverage'].includes(entry.name) ? [] : sourceFiles(path);
    }
    return /\.[mc]?[jt]sx?$/.test(entry.name) ? [path] : [];
  });
}

describe('[isolation-rule-2] the question for whom a message is kept', () => {
  it('is asked only where messages are stored, and never to let somebody do something', () => {
    const files = [...sourceFiles('apps'), ...sourceFiles('packages')];
    // The search reaches the places where a mistake would count.
    expect(files).toContain('packages/jobs/src/queue/job-queue.ts');
    expect(files).toContain('apps/server/src/compose.ts');
    const naming = files.filter((path) =>
      readFileSync(join(repoRoot, path), 'utf8').includes('isMessageKeptFor'),
    );
    expect(naming.filter((path) => path !== ITS_TESTS).sort()).toEqual([...MAY_NAME_IT].sort());
  });
});
