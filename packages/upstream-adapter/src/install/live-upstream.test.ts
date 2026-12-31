import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { PackageFolderVersionReader } from './installed-version.js';
import { UPSTREAM_LOCK } from './upstream-lock.js';

const directory = liveUpstreamDirectory('the check of the installed files', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

describe.skipIf(directory === undefined)(
  '[contract-tests] installed files of real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  () => {
    const PROBLEM = /something is wrong with its installation/;
    const versionFiles = `fuck_data_brokers-${UPSTREAM_LOCK.version}.dist-info`;
    let root: string;
    /** A copy, so that a test can change files in it. */
    let folder: string;

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'unlisted-installed-'));
      folder = join(root, 'packages');
      for (const part of ['fuck_data_brokers', versionFiles]) {
        cpSync(join(directory ?? '', part), join(folder, part), {
          recursive: true,
          filter: (source) => basename(source) !== '__pycache__',
        });
      }
      // Whoever installed it can have made it read-only.
      for (const path of ['.', ...readdirSync(folder, { recursive: true, encoding: 'utf8' })]) {
        chmodSync(join(folder, path), 0o700);
      }
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    const read = () => new PackageFolderVersionReader(folder).read();

    it('are the ones in the list as they stand', async () => {
      expect(await new PackageFolderVersionReader(directory ?? '').read()).toBe(
        UPSTREAM_LOCK.version,
      );
    });

    it('are the ones in the list with and without compiled files', async () => {
      expect(await read()).toBe(UPSTREAM_LOCK.version);
      const compiled = 'fuck_data_brokers/__pycache__/made_up.cpython-313.pyc';
      mkdirSync(join(folder, 'fuck_data_brokers', '__pycache__'));
      writeFileSync(join(folder, compiled), 'made up');
      expect(await read()).toBe(UPSTREAM_LOCK.version);
      appendFileSync(join(folder, versionFiles, 'RECORD'), `${compiled},,\r\n`);
      expect(await read()).toBe(UPSTREAM_LOCK.version);
    });

    it(
      'are each missed when one is gone, and seen when one is changed',
      { timeout: LIVE_TEST_LIMIT_MS },
      async () => {
        const files = readdirSync(folder, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name));
        // Everything but the start script and the compiled files, which are not in the copy.
        expect(files.length).toBeGreaterThan(40);
        const away = join(root, 'away');
        for (const file of files) {
          const name = relative(folder, file);
          cpSync(file, away);
          appendFileSync(file, '#');
          await expect(read(), name).rejects.toThrow(PROBLEM);
          rmSync(file);
          await expect(read(), name).rejects.toThrow(PROBLEM);
          renameSync(away, file);
        }
        expect(await read()).toBe(UPSTREAM_LOCK.version);
      },
    );
  },
);
