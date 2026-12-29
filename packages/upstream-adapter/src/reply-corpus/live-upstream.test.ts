import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadReplyCorpus } from './corpus.js';
import { compareReplay, formatReplayReport, isRecordingWrong } from './replay.js';
import { runClassifier } from './run-classifier.js';

// The directory of an unpacked upstream wheel: see fixtures/reply-corpus/README.md. CI does not
// install upstream yet (issue #51).
const upstreamDirectory = process.env['UNLISTED_UPSTREAM_DIR'];
// GitHub Actions shows what is added to this file on the page of the run.
const summaryFile = process.env['GITHUB_STEP_SUMMARY'];

// The default reporter does not print the name of a skipped test, so say it here.
if (upstreamDirectory === undefined) {
  console.warn(
    'SKIPPED: the reply corpus was not replayed on the real upstream package, because UNLISTED_UPSTREAM_DIR is not set. See fixtures/reply-corpus/README.md.',
  );
}

describe.skipIf(upstreamDirectory === undefined)(
  '[reply-corpus] replay on the real upstream package (skipped unless UNLISTED_UPSTREAM_DIR is set)',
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
    }, 120_000);
  },
);
