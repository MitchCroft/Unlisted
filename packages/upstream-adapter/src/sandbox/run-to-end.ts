import { spawn } from 'node:child_process';
import type { StopSignal } from '@unlisted/core';
import type { SandboxCommand } from './command.js';

export interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
  readonly output: string;
  /** What it wrote to the error output. */
  readonly problem: string;
  /**
   * Why this killed it, if it did: it took too long, was told to stop, or printed too much. It can have
   * ended by itself right before that, and then it has a `code` and all of its output.
   */
  readonly killedFor?: 'time' | 'stop' | 'output';
}

export interface RunOptions {
  readonly folder: string;
  /** All that it gets. Nothing of the app's own environment is passed on. */
  readonly environment: Readonly<Record<string, string>>;
  /** Left out, it has nothing to read. */
  readonly input?: string;
  /** It is killed after that. */
  readonly timeoutMs: number;
  /** It is killed at once when this is aborted. */
  readonly stop?: StopSignal;
  /** The most letters that it may print, both outputs together. It is killed when there are more. */
  readonly mostOutput?: number;
}

/**
 * Runs a command that asks for nothing, and settles once it has ended, also when this killed it. Without a
 * kill, that is when the programs that it has started have closed its outputs too. For anything but
 * upstream's own jobs, which could be in the middle of a save.
 */
export function runToEnd(command: SandboxCommand, options: RunOptions): Promise<Ended> {
  const { folder, environment, input, timeoutMs, stop, mostOutput = Infinity } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command.program, command.args, {
      cwd: folder,
      env: environment,
      stdio: 'pipe',
    });
    const printed = { output: '', problem: '' };
    let killedFor: Ended['killedFor'];
    const killFor = (why: Ended['killedFor']) => (): void => {
      killedFor ??= why;
      child.kill('SIGKILL');
      // A program that it has started has the same outputs, and is not killed with it. Nobody reads from that
      // one any more or waits for it, and it is ended by the system when it writes again. When the app was
      // busy past the time limit, the first one can have ended long before: the app reads that output first.
      setImmediate(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      });
    };
    const collect = (where: keyof typeof printed) => (text: string) => {
      printed[where] += text;
      if (printed.output.length + printed.problem.length > mostOutput) killFor('output')();
    };
    const timer = setTimeout(killFor('time'), timeoutMs);
    const whenStopped = killFor('stop');
    stop?.addEventListener('abort', whenStopped, { once: true });
    const settled = (): void => {
      clearTimeout(timer);
      stop?.removeEventListener('abort', whenStopped);
    };
    child.stdout.setEncoding('utf8').on('data', collect('output'));
    child.stderr.setEncoding('utf8').on('data', collect('problem'));
    // When it stops before it has read everything, its end says why; the broken pipe does not.
    child.stdin.on('error', () => undefined).end(input);
    child.on('error', (error) => {
      settled();
      reject(error);
    });
    child.on('close', (code, signal) => {
      settled();
      resolve({ code, signal, ...printed, ...(killedFor === undefined ? {} : { killedFor }) });
    });
    if (stop?.aborted) whenStopped();
  });
}
