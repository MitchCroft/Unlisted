import { ChildProcess, spawn } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { anyCommand } from './any-command.test-helper.js';
import { sandboxedCommand, type SandboxCommand, type SandboxedJob } from './command.js';

const helper = (name: string) =>
  fileURLToPath(new URL(`./${name}.test-helper.py`, import.meta.url));

export interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
  readonly output: string;
  readonly problem: string;
}

/** Runs a command to its end, with nothing in its environment but what is given. */
export function runToEnd(
  command: SandboxCommand,
  environment: Readonly<Record<string, string>>,
  options: { readonly folder?: string; readonly alsoOpen?: number } = {},
): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.program, command.args, {
      env: environment,
      cwd: options.folder,
      stdio: ['ignore', 'pipe', 'pipe', options.alsoOpen ?? 'ignore'],
      timeout: 60_000,
      killSignal: 'SIGKILL',
    });
    let output = '';
    let problem = '';
    child.stdout?.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.stderr?.setEncoding('utf8').on('data', (text: string) => (problem += text));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal, output, problem });
    });
  });
}

/**
 * Starts a command from a stand-in for the app, and kills the stand-in as soon as the command has
 * printed something. Resolves when the command has ended as well.
 */
export function killAppDuring(
  command: SandboxCommand,
  environment: Readonly<Record<string, string>>,
): Promise<Pick<Ended, 'output' | 'problem'>> {
  const app = `
const { program, args } = JSON.parse(process.argv[1]);
const itself = '"startedBy":' + process.pid;
require('node:child_process').spawn(
  program,
  args.map((argument) => argument.replace(/"startedBy":\\d+/, itself)),
  { stdio: ['ignore', 'inherit', 'inherit'] },
);`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', app, JSON.stringify(command)], {
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let problem = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text;
      child.kill('SIGKILL');
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => (problem += text));
    child.on('error', reject);
    // The command writes to the same two streams, so they stay open until it has ended too.
    child.on('close', () => {
      resolve({ output, problem });
    });
  });
}

/** The folders of one run. All of it is made for the test, and removed with it. */
export class Workplace {
  private readonly root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-sandbox-')));
  /** The job's own folder. */
  readonly own = join(this.root, 'own');
  /** Beside it, with files that the job has no business with. */
  readonly outside = join(this.root, 'outside');
  /** What the job is given to read. */
  readonly readable = join(this.root, 'readable');

  constructor() {
    mkdirSync(this.own, { mode: 0o700 });
    mkdirSync(this.outside);
    mkdirSync(this.readable);
    const emptied = ['empty', 'empty-older', 'empty-newest', 'empty-oldest', 'empty-by-name'];
    for (const name of ['file', 'short', 'add', 'replace', 'remove', 'move-in', ...emptied]) {
      writeFileSync(join(this.outside, name), 'made-up');
    }
    writeFileSync(join(this.readable, 'empty'), 'made-up');
    writeFileSync(join(this.readable, 'readable_module.py'), 'ANSWER = 42\n');
  }

  /** Writes a script that only this test uses, among what the job may read. */
  script(source: string): string {
    const path = join(this.readable, 'script.py');
    writeFileSync(path, source);
    return path;
  }

  /**
   * What everything beside the job's own folder looks like. Any change to a file or what is known about
   * it also changes the last time, which no program can set.
   */
  beside(): ReadonlyMap<string, string> {
    const inside = [this.outside, this.readable].flatMap((folder) => [
      folder,
      ...readdirSync(folder).map((name) => join(folder, name)),
    ]);
    return new Map(
      inside.map((path) => {
        const { ino, mode, size, ctimeNs } = lstatSync(path, { bigint: true });
        return [relative(this.root, path), [ino, mode, size, ctimeNs].join(' ')];
      }),
    );
  }

  remove(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** A second program that the job has no business with: see neighbour.test-helper.py. */
export class Neighbour {
  private constructor(
    /** Where its secret and its sockets are. */
    readonly found: Readonly<Record<string, unknown>> & { readonly jobPort: number },
    readonly stop: () => Promise<void>,
  ) {}

  static async start(python: string, folder: string): Promise<Neighbour> {
    const child = spawn(python, ['-I', '-S', helper('neighbour'), folder], {
      env: { SECRET: 'made-up secret in the environment' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const ended = new Promise<void>((resolve) => {
      child.on('close', () => {
        resolve();
      });
    });
    const line = await new Promise<string>((resolve, reject) => {
      child.stdout.setEncoding('utf8').once('data', resolve);
      child.on('error', reject).on('close', () => {
        reject(new Error('The second program ended'));
      });
    });
    return new Neighbour(JSON.parse(line) as Neighbour['found'], () => {
      child.stdin.end();
      return ended;
    });
  }
}

/** Runs some Python first, and then the launcher or the script in the same process. */
export const startAfter =
  (before: string) =>
  ({ program, args }: SandboxCommand): SandboxCommand => {
    const at = args.findIndex((argument) => argument.endsWith('.py'));
    const go = `import runpy, sys\nsys.argv = sys.argv[1:]\nrunpy.run_path(sys.argv[0], run_name='__main__')`;
    return anyCommand(program, [...args.slice(0, at), '-c', `${before}\n${go}`, ...args.slice(at)]);
  };

/** What the kernel should answer: see kernel.test-helper.py. */
export interface OtherKernel {
  readonly landlock?: number;
  readonly answers?: readonly {
    readonly call: string;
    readonly answer: number;
    readonly argument?: readonly [position: number, value: number];
  }[];
}

export function onOtherKernel(
  python: string,
  kernel: OtherKernel,
  command: SandboxCommand,
): SandboxCommand {
  const args = ['-I', helper('kernel'), JSON.stringify(kernel), command.program, ...command.args];
  return anyCommand(python, args);
}

export const GROUPS = ['needed', 'files', 'ports', 'udp', 'calls'] as const;

/** For each attempt, "done" or the name of the error: see attempts.test-helper.py. */
export type Attempts = Readonly<
  Record<(typeof GROUPS)[number], Readonly<Record<string, string>>>
> & {
  /** What is not as it was beside the job's own folder, however the attempts ended. */
  readonly changed: readonly string[];
};

/** How to run the attempts: through the launcher with these limits, or on their own. */
export type Through =
  | ({
      readonly kernel?: OtherKernel;
      readonly only?: readonly (typeof GROUPS)[number][];
    } & Partial<Pick<SandboxedJob, 'acceptWeaker' | 'strict'>>)
  | 'nothing';

/** Runs every attempt once, in folders of its own. */
export async function tryEverything(
  python: string,
  neighbour: Neighbour,
  through: Through,
): Promise<Attempts> {
  const place = new Workplace();
  try {
    const { outside, readable, own } = place;
    const description = join(readable, 'there.json');
    writeFileSync(description, JSON.stringify({ ...neighbour.found, outside, readable }));
    const script = helper('attempts');
    let command: SandboxCommand;
    if (through === 'nothing') {
      const start = `import runpy, sys; sys.path.append(${JSON.stringify(readable)}); sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")`;
      command = anyCommand(python, ['-I', '-S', '-B', '-c', start, script, description]);
    } else {
      command = sandboxedCommand({
        python,
        run: { kind: 'script', name: script, arguments: [description, ...(through.only ?? [])] },
        readable: [readable],
        ports: [neighbour.found.jobPort, 53],
        acceptWeaker: through.acceptWeaker ?? false,
        strict: through.strict ?? false,
      });
      if (through.kernel !== undefined) command = onOtherKernel(python, through.kernel, command);
    }
    const before = place.beside();
    const { code, signal, output, problem } = await runToEnd(
      command,
      { FDB_HOME: own },
      // Only the launcher goes to the job's folder by itself.
      through === 'nothing' ? { folder: own } : {},
    );
    if (code !== 0) {
      throw new Error(`The attempts ended with ${String(code ?? signal)}: ${problem}`);
    }
    const after = place.beside();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (name) => before.get(name) !== after.get(name),
    );
    return { ...(JSON.parse(output) as Omit<Attempts, 'changed'>), changed };
  } finally {
    place.remove();
  }
}

/**
 * From now on the system refuses every signal to a process that the app started, as it does when that
 * process has another user or a security module forbids it. Node tells of that with an error of the
 * process, one for each signal. Gives the signals that were refused. `vi.restoreAllMocks` ends it.
 */
export function refuseSignals(): readonly unknown[] {
  const refused: unknown[] = [];
  vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (
    this: ChildProcess,
    signal,
  ) {
    refused.push(signal);
    this.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' }));
    return false;
  });
  return refused;
}
