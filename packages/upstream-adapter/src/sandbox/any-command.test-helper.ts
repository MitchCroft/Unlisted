import type { SandboxCommand } from './command.js';

/**
 * A command that does not go through the launcher. Only for tests: to compare what a program can do
 * without its limits, or to start something else than upstream. subprocess-imports.test.ts in
 * packages/repo-automation has a list of the files that use it.
 */
export function anyCommand(program: string, args: readonly string[]): SandboxCommand {
  return { program, args } as unknown as SandboxCommand;
}
