import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { sandboxedCommand } from './command.js';
import { runToEnd } from './run-to-end.js';

/** Where most systems have a Python of their own. */
export const SYSTEM_PYTHON = '/usr/bin/python3';

export interface UpstreamScript {
  /** Absolute path of the system's own Python. */
  readonly python: string;
  /** Absolute path of a script of this repository. It prints one JSON value. */
  readonly script: string;
  /** Absolute path of the folder that holds the unpacked upstream package. The script can import it. */
  readonly upstreamDirectory: string;
  readonly arguments?: readonly string[];
  readonly input?: string;
  /** Variables besides FDB_HOME, unchecked. For what upstream makes of settings that the app refuses. */
  readonly environment?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

/**
 * Asks upstream something for research, or for a test: runs a script of this repository in the sandbox
 * with an empty folder of its own, and gives what it prints. It has no network at all. It runs in the
 * strict form, so it fails if upstream tries something that it may not do. Not for jobs.
 */
export async function runUpstreamScript(options: UpstreamScript): Promise<unknown> {
  const { python, script, upstreamDirectory } = options;
  const name = basename(script);
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'unlisted-upstream-script-'));
  try {
    const { code, signal, output, problem } = await runToEnd(
      sandboxedCommand({
        python,
        run: { kind: 'script', name: script, arguments: options.arguments ?? [] },
        readable: [upstreamDirectory],
        ports: [],
        acceptWeaker: false,
        strict: true,
      }),
      {
        folder,
        environment: { LC_ALL: 'C.UTF-8', ...options.environment, FDB_HOME: folder },
        ...(options.input === undefined ? {} : { input: options.input }),
        timeoutMs: options.timeoutMs,
      },
    );
    if (code !== 0) throw new Error(`${name} ended with ${String(code ?? signal)}:\n${problem}`);
    try {
      return JSON.parse(output) as unknown;
    } catch {
      throw new Error(`${name} printed something unexpected`);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
