import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxedCommand } from './command.js';
import { NO_REASON, sandboxRefusal } from './refusal.js';
import { runToEnd } from './run-to-end.js';

export interface SandboxCheckOptions {
  /** Absolute path of the system's own Python. */
  readonly python: string;
  readonly acceptWeaker: boolean;
  /** Tests use shorter ones. */
  readonly times?: { readonly killAfterMs: number; readonly giveUpAfterMs: number };
}

export type SandboxCheck =
  | {
      readonly outcome: 'limited';
      /** False only with the weaker protection that the operator has accepted. */
      readonly files: boolean;
      /** False on a kernel older than 6.7. A job can then connect to any port. True is about TCP. */
      readonly ports: boolean;
      /** Whether what a job sends with UDP is limited to ports as well. Few systems can do that yet. */
      readonly udp: boolean;
      /** The version of Landlock, the part of Linux that limits both. 0 without it. */
      readonly landlock: number;
    }
  /**
   * `no-support`: this system lacks something that the limits need, as the reason says. `failed`:
   * anything else, which accepting weaker protection does not solve.
   */
  | { readonly outcome: 'no-support' | 'failed'; readonly reason: string };

/**
 * Once the program is killed, `runToEnd` waits for nothing else, also not for another program that a script
 * has started. The check gives up a little later, in case the system cannot end the program at all.
 */
const TIMES = { killAfterMs: 30_000, giveUpAfterMs: 35_000 };

/**
 * Finds out whether jobs can run on this system, by starting one that does nothing. The launcher sets
 * the limits, tries them from the inside and says which of them hold.
 */
export async function checkSandbox({
  python,
  acceptWeaker,
  times: { killAfterMs, giveUpAfterMs } = TIMES,
}: SandboxCheckOptions): Promise<SandboxCheck> {
  let folder: string;
  try {
    // The real path, because a job's folder may not lie behind a link. Only its owner can open it.
    folder = await mkdtemp(join(await realpath(tmpdir()), 'unlisted-sandbox-check-'));
  } catch {
    return failed('a temporary folder could not be made');
  }
  try {
    const command = sandboxedCommand({
      python,
      acceptWeaker,
      run: { kind: 'check' },
      readable: [],
      // A job that may use a port, so that the check also tries another one.
      ports: [443],
    });
    const environment = { FDB_HOME: folder };
    const ended = await within(
      giveUpAfterMs,
      runToEnd(command, { folder, environment, timeoutMs: killAfterMs }),
    );
    // One that ended by itself right before it would have been killed has its answer read.
    if (ended === 'no end' || (ended.killedFor === 'time' && ended.code === null)) {
      return failed('the check of the sandbox did not end');
    }
    const { code, output, problem } = ended;
    if (code === 0) return parseAnswer(output);
    const refusal = sandboxRefusal(code, problem);
    if (refusal !== undefined && refusal.reason !== NO_REASON) return refusal;
    return failed('the check of the sandbox ended without saying why');
  } catch {
    // The error would name the path of the program and of the folder.
    return failed('Python could not be started');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function within<T>(ms: number, work: Promise<T>): Promise<T | 'no end'> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<'no end'>((resolve) => {
    timer = setTimeout(resolve, ms, 'no end' as const);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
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
    !('udp' in limits) ||
    !('landlock' in limits) ||
    typeof limits.files !== 'boolean' ||
    typeof limits.ports !== 'boolean' ||
    typeof limits.udp !== 'boolean' ||
    typeof limits.landlock !== 'number'
  ) {
    return failed('the check of the sandbox gave an unexpected answer');
  }
  const { files, ports, udp, landlock } = limits;
  return { outcome: 'limited', files, ports, udp, landlock };
}

function failed(reason: string): SandboxCheck {
  return { outcome: 'failed', reason };
}
