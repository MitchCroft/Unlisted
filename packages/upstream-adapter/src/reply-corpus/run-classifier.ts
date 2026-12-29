import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildJobEnvironment } from '../job-environment.js';
import type { ClassifierRun } from './replay.js';

const SCRIPT = fileURLToPath(new URL('./classify.py', import.meta.url));
const TIMEOUT_MS = 100_000;

/** Runs classify.py against an unpacked upstream package. Takes about a second. */
export async function runClassifier(
  upstreamDirectory: string,
  texts: readonly string[],
): Promise<ClassifierRun> {
  const running = promisify(execFile)('python3', ['-I', '-B', SCRIPT, upstreamDirectory], {
    // Classifying reads no one's folder; FDB_HOME makes sure a developer's own is never touched.
    env: buildJobEnvironment({
      home: tmpdir(),
      mail: {},
      inherited: { PATH: '/usr/local/bin:/usr/bin:/bin', LC_ALL: 'C.UTF-8' },
    }),
    timeout: TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  // If Python stops before it has read everything, its exit code says why; the broken pipe does not.
  running.child.stdin?.on('error', () => undefined).end(JSON.stringify(texts));
  const { stdout } = await running;
  const result: unknown = JSON.parse(stdout);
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
