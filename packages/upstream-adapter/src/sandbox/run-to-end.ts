import { spawn } from 'node:child_process';
import type { SandboxCommand } from './command.js';

export interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
  readonly output: string;
  /** What it wrote to the error output. */
  readonly problem: string;
}

export interface RunOptions {
  readonly folder: string;
  /** All that it gets. Nothing of the app's own environment is passed on. */
  readonly environment: Readonly<Record<string, string>>;
  /** Left out, it has nothing to read. */
  readonly input?: string;
  /** It is killed after that. */
  readonly timeoutMs: number;
}

/** Runs a command that asks for nothing, and settles once it has ended. For anything but jobs. */
export function runToEnd(command: SandboxCommand, options: RunOptions): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.program, command.args, {
      cwd: options.folder,
      env: options.environment,
      stdio: 'pipe',
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
    });
    let output = '';
    let problem = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (problem += text));
    // When it stops before it has read everything, its end says why; the broken pipe does not.
    child.stdin.on('error', () => undefined).end(options.input);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal, output, problem });
    });
  });
}
