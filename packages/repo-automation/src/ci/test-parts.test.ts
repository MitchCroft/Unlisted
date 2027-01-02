import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createVitest } from 'vitest/node';
import { inOrderOfPart, noteOnSlowFiles, partOf, SlowFileNote, TEST_PARTS } from './test-parts.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

/** Every file below `packages` and `apps` whose name says that it is a test, whatever its ending. */
const filesNamedAsTests = ['packages', 'apps']
  .flatMap((folder) =>
    readdirSync(join(repoRoot, folder), { withFileTypes: true }).flatMap((entry) =>
      readdirSync(join(repoRoot, folder, entry.name), { recursive: true, encoding: 'utf8' }).map(
        (name) => `${folder}/${entry.name}/${name.replaceAll('\\', '/')}`,
      ),
    ),
  )
  .filter((name) => !/\/(node_modules|dist)\//.test(name))
  .filter((name) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name))
  .sort();

/** What Vitest itself runs for `npm test -- --shard=1/3` and so on, or for `npm test` alone. */
async function filesThatVitestRuns(shard?: string): Promise<string[]> {
  const vitest = await createVitest({
    root: repoRoot,
    watch: false,
    ...(shard === undefined ? {} : { shard }),
  });
  try {
    const all = await vitest.globTestSpecifications();
    const sequencer = new vitest.config.sequence.sequencer(vitest);
    const chosen = shard === undefined ? all : await sequencer.shard(all);
    const sorted = await sequencer.sort(chosen);
    return sorted.map(({ moduleId }) => relative(repoRoot, moduleId).replaceAll('\\', '/'));
  } finally {
    await vitest.close();
  }
}

describe('[repo-automation] the parts in which GitHub runs the tests', () => {
  let everything: string[];
  let parts: string[][];

  beforeAll(async () => {
    everything = await filesThatVitestRuns();
    parts = [];
    for (const index of TEST_PARTS.keys()) {
      parts.push(await filesThatVitestRuns(`${String(index + 1)}/${String(TEST_PARTS.length)}`));
    }
  }, 120_000);

  it('together run each test file of the repository exactly once', () => {
    expect(filesNamedAsTests.length).toBeGreaterThan(100);
    expect([...everything].sort()).toEqual(filesNamedAsTests);
    expect(parts.flat().sort()).toEqual(filesNamedAsTests);
  });

  it('start with the files of their list, in that order', () => {
    for (const [index, listed] of TEST_PARTS.entries()) {
      expect(parts[index]?.slice(0, listed.length)).toEqual(listed);
    }
  });

  it('only list files that are there, and none twice', () => {
    const listed = TEST_PARTS.flat();
    expect(listed.filter((name) => !filesNamedAsTests.includes(name))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('refuse another number of parts than there is, so that none is left out', async () => {
    const count = TEST_PARTS.length;
    for (const wrong of [count - 1, count + 1]) {
      await expect(filesThatVitestRuns(`1/${String(wrong)}`)).rejects.toThrow(
        `The tests are in ${String(count)} parts, not ${String(wrong)}`,
      );
    }
  });

  it('take a file that is on no list into the last part', () => {
    const lists = [['a.test.ts', 'b.test.ts'], ['c.test.ts']];
    expect(partOf('b.test.ts', lists)).toBe(1);
    expect(partOf('c.test.ts', lists)).toBe(2);
    expect(partOf('new.test.ts', lists)).toBe(2);
  });

  it('keep the order of files that are on no list', () => {
    const lists = [['slow.test.ts', 'slower.test.ts']];
    const order = ['b.test.ts', 'slower.test.ts', 'a.test.ts', 'slow.test.ts'];
    expect(inOrderOfPart(order, (name) => name, lists)).toEqual([
      'slow.test.ts',
      'slower.test.ts',
      'b.test.ts',
      'a.test.ts',
    ]);
  });

  it('name the slow files that are on no list, the longest first, and no others', () => {
    const files = [
      { name: 'listed.test.ts', seconds: 300 },
      { name: 'quick.test.ts', seconds: 59 },
      { name: 'slow.test.ts', seconds: 61.4 },
      { name: 'slower.test.ts', seconds: 200 },
    ];
    const note = noteOnSlowFiles(files, [['listed.test.ts'], []]);
    expect(note).toMatch(/^::notice /);
    expect(note).toContain('slower.test.ts (200 s), slow.test.ts (61 s)');
    expect(note).not.toMatch(/listed\.test|quick|\n/);
    expect(noteOnSlowFiles(files.slice(0, 2), [['listed.test.ts'], []])).toBeUndefined();
  });

  it('say so at the end of a run in parts, beside what Vitest itself prints', async () => {
    for (const shard of [undefined, '3/3']) {
      const vitest = await createVitest({ root: repoRoot, watch: false, ...(shard && { shard }) });
      try {
        const { reporters } = vitest.config;
        expect(reporters.length).toBeGreaterThan(1);
        // By name, because Vitest loads the configuration apart from this test.
        expect(reporters.map((each) => (each as object).constructor.name)).toContain(
          SlowFileNote.name,
        );
        const printed: string[] = [];
        const reporter = new SlowFileNote((line) => printed.push(line));
        reporter.onInit(vitest);
        reporter.onTestRunEnd([
          {
            moduleId: join(repoRoot, 'packages/made-up/src/slow.test.ts'),
            diagnostic: () => ({ duration: 90_000 }),
          },
        ]);
        expect(printed).toEqual(
          shard === undefined
            ? []
            : [expect.stringContaining('packages/made-up/src/slow.test.ts (90 s)')],
        );
      } finally {
        await vitest.close();
      }
    }
  });

  // The job with the real servers picks its files by this name. Elsewhere their tests are skipped, so
  // one with another name would never run.
  it('have the tests that need a real Postgres server only in files with that name', () => {
    const needing = filesNamedAsTests.filter((name) =>
      /process\.env\W+UNLISTED_TEST_POSTGRES_URL/.test(readFileSync(join(repoRoot, name), 'utf8')),
    );
    expect(needing.length).toBeGreaterThan(0);
    expect(needing).toEqual(
      filesNamedAsTests.filter((name) => basename(name) === 'postgres-server.test.ts'),
    );
    expect(needing.filter((name) => !name.startsWith('packages/db/'))).toEqual([]);
  });
});
