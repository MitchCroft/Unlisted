import type { UpstreamLock } from './upstream-lock.js';

export interface InstallCommandInput {
  readonly lock: UpstreamLock;
  readonly readFile: (path: string) => Buffer;
}

export function runInstallCommand(_args: readonly string[], _input: InstallCommandInput): string {
  return '{}';
}
