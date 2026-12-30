import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import { runClassifier as run } from './run-classifier.js';

const machine = await sandboxOnThisMachine();
const runClassifier = (directory: string, texts: readonly string[]) =>
  run(directory, texts, machine?.python);

// A made-up package with upstream's name and shape stands in for the real one, which
// live-upstream.test.ts runs.
describe.skipIf(machine === undefined)(
  '[reply-corpus] runClassifier (skipped without the sandbox)',
  () => {
    let directory: string;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'unlisted-corpus-'));
    });

    afterEach(() => {
      rmSync(directory, { recursive: true });
    });

    function writePackage(...classify: string[]): void {
      const home = join(directory, 'fuck_data_brokers');
      mkdirSync(home);
      writeFileSync(join(home, '__init__.py'), "VERSION = '1.0.0.post1'\n");
      writeFileSync(
        join(home, 'replies.py'),
        ['import os, socket', 'def classify(text):', ...classify.map((line) => `    ${line}`)].join(
          '\n',
        ),
      );
    }

    it('returns the version and one class per text, in order', async () => {
      writePackage("return 'done' if text == 'gelöscht\\nok' else 'unclear'");
      expect(await runClassifier(directory, ['Hello', 'gelöscht\nok'])).toEqual({
        upstreamVersion: '1.0.0.post1',
        classes: ['unclear', 'done'],
      });
    });

    it('refuses the network to upstream', async () => {
      writePackage("socket.create_connection(('127.0.0.1', 9))");
      await expect(runClassifier(directory, ['Hello'])).rejects.toThrow('refused by classify.py');
    });

    it("passes on none of the app's own environment", async () => {
      writePackage("return 'leaked' if 'VITEST' in os.environ else 'clean'");
      expect((await runClassifier(directory, ['Hello'])).classes).toEqual(['clean']);
    });

    it('fails when the directory holds no upstream package', async () => {
      await expect(runClassifier(directory, ['Hello'])).rejects.toThrow('fuck_data_brokers');
    });
  },
);
