/**
 * Prints the replay report, then records the classes that this upstream release gives.
 * Usage: npx tsx packages/upstream-adapter/src/reply-corpus/record.ts <upstream directory>
 * See fixtures/reply-corpus/README.md.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CORPUS_FILE, isReplyClass, loadReplyCorpus, serialiseReplyCorpus } from './corpus.js';
import { compareReplay, formatReplayReport } from './replay.js';
import { runClassifier } from './run-classifier.js';

const [upstreamDirectory] = process.argv.slice(2);
if (upstreamDirectory === undefined) {
  throw new Error('Name the directory that holds the unpacked upstream package');
}

const corpus = loadReplyCorpus();
const run = await runClassifier(
  resolve(upstreamDirectory),
  corpus.entries.map((entry) => entry.text),
);
console.log(formatReplayReport(compareReplay(corpus, run)));

const entries = corpus.entries.map((entry, index) => {
  const observedClass = run.classes[index];
  if (!isReplyClass(observedClass)) {
    throw new Error(
      `Add ${String(observedClass)} to REPLY_CLASSES first: the app does not know it`,
    );
  }
  return { ...entry, observedClass };
});
writeFileSync(CORPUS_FILE, serialiseReplyCorpus({ upstreamVersion: run.upstreamVersion, entries }));
