import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const LAUNCHER = fileURLToPath(new URL('./launcher.py', import.meta.url));

/** What one process that runs upstream may use. Everything else is refused: see launcher.py. */
export interface SandboxedJob {
  /**
   * Absolute path of the system's own Python, which reads nothing but its standard library until the
   * limits hold. The folder that upstream is installed in goes in `readable`.
   */
  readonly python: string;
  readonly run:
    | { readonly kind: 'module'; readonly name: string; readonly arguments: readonly string[] }
    /** `name` is the absolute path of a script of this repository. */
    | { readonly kind: 'script'; readonly name: string; readonly arguments: readonly string[] }
    /** Runs nothing, and prints which limits hold. See check.ts. */
    | { readonly kind: 'check' };
  /** Absolute paths of the folders and files that the job may read. Python also imports from them. */
  readonly readable: readonly string[];
  /** The network ports that the job may connect to, 53 for looking up names among them. */
  readonly ports: readonly number[];
  /**
   * Whether the operator has accepted weaker protection. It is used only where the system cannot limit
   * files: then the job runs with the filter for system calls alone.
   */
  readonly acceptWeaker: boolean;
  /**
   * For tests: a refusal ends the job, so that a job which copes with it is noticed. For files, ports
   * and kinds of sockets that works where Python reports the error.
   */
  readonly strict?: boolean;
}

/**
 * How the launcher ends when it does not start a job. Upstream uses neither code, but nothing keeps a
 * job from it. So they are good for saying what is wrong, and no proof that nothing ran.
 */
export const SANDBOX_EXIT_CODES = {
  /** This system lacks something that the limits need. */
  noSupport: 100,
  /** The limits could not be set or do not hold, or the launcher was started wrongly. */
  notSafe: 101,
} as const;

/** A program and its arguments. Holds no secret: other users can list running commands. */
export interface SandboxCommand {
  readonly program: string;
  readonly args: readonly string[];
}

/**
 * The command that runs a job in the sandbox. Its environment comes from `buildJobEnvironment`, where
 * FDB_HOME is the only folder that the job may change. That folder must be closed to other users.
 *
 * Only this process can start it, because the kernel ends a job as soon as the app ends, even if the
 * app is killed. The kernel looks at the thread that started the job, not at the whole process. So
 * start it from the main thread: a job that a worker thread started ends with that thread.
 */
export function sandboxedCommand({ python, strict = false, ...job }: SandboxedJob): SandboxCommand {
  if (!isAbsolute(python)) {
    throw new Error('The path to Python must be an absolute path');
  }
  // -I and -S leave only the standard library to load from, and -B writes no compiled files.
  return {
    program: python,
    args: ['-I', '-S', '-B', LAUNCHER, JSON.stringify({ ...job, strict, startedBy: process.pid })],
  };
}
