import { fileURLToPath } from 'node:url';
import { runUpstreamScript, SYSTEM_PYTHON } from '../sandbox/run-script.js';
import type { ClassifierRun } from './replay.js';

const SCRIPT = fileURLToPath(new URL('./classify.py', import.meta.url));
const TIMEOUT_MS = 100_000;

/** Runs classify.py against an unpacked upstream package. Takes about a second. */
export async function runClassifier(
  upstreamDirectory: string,
  texts: readonly string[],
  python = SYSTEM_PYTHON,
): Promise<ClassifierRun> {
  const result = await runUpstreamScript({
    python,
    script: SCRIPT,
    upstreamDirectory,
    input: JSON.stringify(texts),
    timeoutMs: TIMEOUT_MS,
  });
  if (
    typeof result !== 'object' ||
    result === null ||
    !('upstreamVersion' in result) ||
    typeof result.upstreamVersion !== 'string' ||
    !('classes' in result) ||
    !Array.isArray(result.classes)
  ) {
    throw new Error('classify.py printed something unexpected');
  }
  return { upstreamVersion: result.upstreamVersion, classes: result.classes.map(String) };
}
