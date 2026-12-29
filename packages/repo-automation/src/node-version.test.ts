import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Version = readonly [major: number, minor: number, patch: number];

const readRepoFile = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** Reads the first version of each supported Node line from "Node 22.18 or newer (or 24)". */
function statedVersions(document: string): readonly Version[] {
  const stated = /Node (\d+)\.(\d+) or newer \(or (\d+)\)/.exec(document);
  if (stated === null) throw new Error('No "Node X.Y or newer (or Z)" statement found');
  return [
    [Number(stated[1]), Number(stated[2]), 0],
    [Number(stated[3]), 0, 0],
  ];
}

const compare = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * Covers the range forms the lock file uses: `>=1.2.3`, `^1.2.3` and a bare major, joined by `||`.
 * Anything else throws, so a new form is noticed instead of being misread. None of these forms can
 * exclude a later release of the same major, so checking the first version of a line is enough.
 */
function satisfies(version: Version, range: string): boolean {
  return range.split('||').some((alternative) => {
    const parts = /^(>=|\^|)\s*v?(\d+)(?:\.(\d+|x))?(?:\.(\d+|x))?$/.exec(alternative.trim());
    const operator = parts?.[1];
    if (parts === null || (operator === '' && parts[3] !== undefined)) {
      throw new Error(`Unsupported engines.node range: ${range}`);
    }
    const part = (text: string | undefined): number =>
      text === undefined || text === 'x' ? 0 : Number(text);
    const lowest: Version = [part(parts[2]), part(parts[3]), part(parts[4])];
    return compare(version, lowest) >= 0 && (operator === '>=' || version[0] === lowest[0]);
  });
}

function lockedNodeRanges(): readonly { name: string; range: string }[] {
  const lock = JSON.parse(readRepoFile('package-lock.json')) as {
    packages: Record<string, { engines?: { node?: string } }>;
  };
  return Object.entries(lock.packages).flatMap(([name, { engines }]) =>
    engines?.node === undefined ? [] : [{ name, range: engines.node }],
  );
}

describe('[repo-automation] stated Node version for development', () => {
  it.each(['README.md', 'AGENTS.md'])('%s states versions every locked package accepts', (path) => {
    const ranges = lockedNodeRanges();
    expect(ranges.length).toBeGreaterThan(0);

    for (const version of statedVersions(readRepoFile(path))) {
      const refusing = ranges.filter(({ range }) => !satisfies(version, range));
      expect(refusing, `packages that refuse Node ${version.join('.')}`).toEqual([]);
    }
  });

  it.each<[Version, string, boolean]>([
    [[22, 18, 0], '>=22.18', true],
    [[22, 17, 9], '>=22.18.0', false],
    [[24, 0, 0], '^20.19.0 || ^22.13.0 || >=24', true],
    [[23, 0, 0], '^22.12.0 || ^24.0.0 || >=26.0.0', false],
    [[22, 18, 0], '18 || 20 || >=22', true],
    [[22, 18, 0], '18 || 20', false],
  ])('reads whether %j satisfies "%s" as %s', (version, range, expected) => {
    expect(satisfies(version, range)).toBe(expected);
  });

  it('refuses a range form it does not know', () => {
    expect(() => satisfies([22, 18, 0], '>=20 <23')).toThrow('Unsupported');
  });
});
