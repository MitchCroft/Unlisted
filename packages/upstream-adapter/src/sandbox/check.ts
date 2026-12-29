import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxedCommand, SANDBOX_EXIT_CODES } from './command.js';

export interface SandboxCheckOptions {
  /** Absolute path of the system's own Python. */
  readonly python: string;
  readonly acceptWeaker: boolean;
}

export type SandboxCheck =
  | {
      readonly outcome: 'limited';
      /** False only with the weaker protection that the operator has accepted. */
      readonly files: boolean;
      /** False on a kernel older than 6.7. A job can then connect to any port. */
      readonly ports: boolean;
      /** The version of Landlock, the part of Linux that limits both. 0 without it. */
      readonly landlock: number;
    }
  /**
   * `no-support`: this system lacks something that the limits need, as the reason says. `failed`:
   * anything else, which accepting weaker protection does not solve.
   */
  | { readonly outcome: 'no-support' | 'failed'; readonly reason: string };

const TIMEOUT_MS = 30_000;

/**
 * Finds out whether jobs can run on this system, by starting one that does nothing. The launcher sets
 * the limits, tries them from the inside and says which of them hold.
 */
export async function checkSandbox(options: SandboxCheckOptions): Promise<SandboxCheck> {
  let folder: string;
  try {
    // The real path, because a job's folder may not lie behind a link. Only its owner can open it.
    folder = await mkdtemp(join(await realpath(tmpdir()), 'unlisted-sandbox-check-'));
  } catch {
    return failed('a temporary folder could not be made');
  }
  try {
    const { code, output, problem } = await runCheck(options, folder);
    if (code === 0) return parseAnswer(output);
    const reason = /^sandbox: (.+)$/m.exec(problem)?.[1];
    if (code === SANDBOX_EXIT_CODES.noSupport && reason !== undefined) {
      return { outcome: 'no-support', reason };
    }
    return failed(reason ?? 'the check of the sandbox ended without saying why');
  } catch {
    // The error would name the path of the program and of the folder.
    return failed('Python could not be started');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

interface Ended {
  readonly code: number | null;
  readonly output: string;
  readonly problem: string;
}

function runCheck({ python, acceptWeaker }: SandboxCheckOptions, folder: string): Promise<Ended> {
  const { program, args } = sandboxedCommand({
    python,
    run: { kind: 'check' },
    readable: [],
    // A job that may use a port, so that the check also tries another one.
    ports: [443],
    acceptWeaker,
  });
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: folder,
      env: { FDB_HOME: folder },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
    let output = '';
    let problem = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (problem += text));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, output, problem });
    });
  });
}

function parseAnswer(output: string): SandboxCheck {
  let limits: unknown;
  try {
    limits = JSON.parse(output);
  } catch {
    // Not the launcher's answer: the check below refuses it.
  }
  if (
    typeof limits !== 'object' ||
    limits === null ||
    !('files' in limits) ||
    !('ports' in limits) ||
    !('landlock' in limits) ||
    typeof limits.files !== 'boolean' ||
    typeof limits.ports !== 'boolean' ||
    typeof limits.landlock !== 'number'
  ) {
    return failed('the check of the sandbox gave an unexpected answer');
  }
  const { files, ports, landlock } = limits;
  return { outcome: 'limited', files, ports, landlock };
}

function failed(reason: string): SandboxCheck {
  return { outcome: 'failed', reason };
}
