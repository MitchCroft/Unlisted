import { appendFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { loadReplyCorpus } from './corpus.js';
import { compareReplay, formatReplayReport, isRecordingWrong } from './replay.js';
import { runClassifier } from './run-classifier.js';

// The directory of an unpacked upstream wheel: see fixtures/reply-corpus/README.md.
const upstreamDirectory = liveUpstreamDirectory('the reply corpus replay', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
// GitHub Actions shows what is added to this file on the page of the run.
const summaryFile = process.env['GITHUB_STEP_SUMMARY'];

describe.skipIf(upstreamDirectory === undefined)(
  '[reply-corpus] replay on the real upstream package (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('reports every class change, and fails only if the recorded version disagrees', async () => {
      const corpus = loadReplyCorpus();
      const run = await runClassifier(
        upstreamDirectory ?? '',
        corpus.entries.map((entry) => entry.text),
      );
      const report = compareReplay(corpus, run);
      const text = formatReplayReport(report);
      console.log(text);
      if (summaryFile !== undefined) {
        appendFileSync(summaryFile, text);
      }
      expect(isRecordingWrong(report), text).toBe(false);
    });
  },
);
