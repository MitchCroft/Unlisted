import { UpstreamError } from '@unlisted/core';
import { buildJobEnvironment, type JobEnvironmentInput } from '../job-environment.js';
import { refuseIfNotSafe } from '../mail-program/run-mail-program.js';
import type { JobCommand } from '../mcp/index.js';
import { upstreamCommand, type SandboxedUpstream } from '../sandbox/index.js';
import { runToEnd } from '../sandbox/run-to-end.js';
import { codeOf } from '../state/state-file.js';

/** One that lists 50 requests takes less than a second. */
const TIMEOUT_MS = 30_000;
/** One page of a list has about 6,000 letters. */
const MOST_OUTPUT = 200_000;

/** Runs commands of upstream that only print something which its tools do not tell. */
export interface UpstreamCommands {
  /**
   * What one printed. Nothing of it is in an error. The process has ended when this settles. Upstream can save
   * the record meanwhile, in one step, so one that was killed leaves the record as it was or as it should be.
   */
  output(job: JobEnvironmentInput, args: readonly string[]): Promise<string>;
}

/** Starts commands of upstream through the launcher. They need no website. */
export const commandsOf =
  (upstream: SandboxedUpstream) =>
  (...args: readonly string[]): JobCommand => {
    const run = { kind: 'module', name: 'fuck_data_brokers', arguments: args } as const;
    return (environment) => upstreamCommand(upstream, run, environment, { websites: false });
  };

export class SubprocessCommands implements UpstreamCommands {
  constructor(
    private readonly commandFor: (...args: readonly string[]) => JobCommand,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {}

  async output(job: JobEnvironmentInput, args: readonly string[]): Promise<string> {
    const environment = buildJobEnvironment(job);
    const ended = await runToEnd(this.commandFor(...args)(environment), {
      ...{ folder: job.home, environment, timeoutMs: this.timeoutMs, mostOutput: MOST_OUTPUT },
    }).catch((error: unknown): never => {
      // Node names the path in its error, so that one is dropped.
      const why = codeOf(error) ?? 'unknown error';
      throw new UpstreamError('not-finished', `Could not start upstream: ${why}`, 'JOB-02');
    });
    const { code, killedFor, output, signal } = ended;
    if (killedFor === 'time') throw failed('took too long');
    if (killedFor === 'output') throw failed('printed too much');
    if (code === 0) return output;
    if (output === '') refuseIfNotSafe(ended);
    throw failed(`ended with ${String(code ?? signal)}`);
  }
}

const failed = (how: string): UpstreamError =>
  new UpstreamError('not-finished', `A command of upstream ${how}`);
