import { createHash } from 'node:crypto';
import { classifyRelease } from './classify-release.js';
import { readWheel } from './read-wheel.js';
import { pipRequirement, type UpstreamLock } from './upstream-lock.js';

export interface InstallCommandInput {
  readonly lock: UpstreamLock;
  readonly readFile: (path: string) => Buffer;
}

const USAGE = `Usage: cli.ts requirement
       cli.ts classify <pinned wheel> <candidate wheel>`;

/** Runs one command and returns what to print. Commands are described in docs/upstream/versioning.md. */
export function runInstallCommand(args: readonly string[], input: InstallCommandInput): string {
  const [command, pinnedPath, candidatePath] = args;
  if (command === 'requirement' && args.length === 1) return pipRequirement(input.lock);
  if (
    command === 'classify' &&
    args.length === 3 &&
    pinnedPath !== undefined &&
    candidatePath !== undefined
  ) {
    const pinned = input.readFile(pinnedPath);
    if (createHash('sha256').update(pinned).digest('hex') !== input.lock.wheel.sha256) {
      throw new Error(`${pinnedPath} is not the wheel pinned in upstream.lock.json`);
    }
    const candidate = input.readFile(candidatePath);
    return JSON.stringify(classifyRelease(readWheel(pinned), readWheel(candidate)), null, 2);
  }
  throw new Error(USAGE);
}
