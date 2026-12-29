import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PythonInstalledVersionReader } from './installed-version.js';

const VERSION = '1.0.0.post202601010000';
const hasPython = spawnSync('python3', ['--version']).status === 0;

describe('[upstream-pinning] PythonInstalledVersionReader', () => {
  it('fails, rather than reporting nothing installed, when Python cannot be started', async () => {
    const reader = new PythonInstalledVersionReader('/nonexistent/python3');
    await expect(reader.read()).rejects.toThrow(/Could not read the installed upstream version/);
  });

  // Skipped only where there is no python3. Uses an empty virtual environment, not upstream.
  describe.skipIf(!hasPython)('with a real Python', () => {
    let root = '';
    let python = '';
    let sitePackages = '';

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), 'unlisted-version-'));
      execFileSync('python3', ['-m', 'venv', '--without-pip', root]);
      python = join(root, 'bin', 'python');
      const [versioned = ''] = readdirSync(join(root, 'lib'));
      sitePackages = join(root, 'lib', versioned, 'site-packages');
    });

    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('reports nothing when upstream is not installed', async () => {
      expect(await new PythonInstalledVersionReader(python).read()).toBeUndefined();
    });

    it('reports the full post-release string of the installed package', async () => {
      const dist = join(sitePackages, `fuck_data_brokers-${VERSION}.dist-info`);
      mkdirSync(dist);
      writeFileSync(
        join(dist, 'METADATA'),
        `Metadata-Version: 2.4\nName: fuck-data-brokers\nVersion: ${VERSION}\n`,
      );
      expect(await new PythonInstalledVersionReader(python).read()).toBe(VERSION);
    });
  });
});
