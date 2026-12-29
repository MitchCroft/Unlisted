import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const setupFile = fileURLToPath(new URL('./setup.ts', import.meta.url));

const packages = ['packages', 'apps'].flatMap((folder) =>
  readdirSync(resolve(repoRoot, folder), { withFileTypes: true })
    .filter((entry) => existsSync(resolve(repoRoot, folder, entry.name, 'package.json')))
    .map((entry) => `${folder}/${entry.name}`),
);

const setupFilesOf = async (config: string): Promise<string[]> => {
  const module = (await import(config)) as {
    default: { test?: { setupFiles?: string | string[] } };
  };
  return [module.default.test?.setupFiles ?? []].flat();
};

describe('[test-egress] every package', () => {
  it('is looked at', () => {
    expect(packages).toEqual(expect.arrayContaining(['packages/testing', 'apps/web']));
  });

  it.each(packages)('%s runs its tests behind the egress guard', async (name) => {
    const folder = resolve(repoRoot, name);
    const configs = readdirSync(folder).filter((file) => /^vite(st)?\.config\.\w+$/.test(file));
    expect(configs).not.toEqual([]);
    for (const config of configs) {
      const setupFiles = await setupFilesOf(resolve(folder, config));
      expect(setupFiles.map((file) => resolve(folder, file))).toContain(setupFile);
    }
  });
});
