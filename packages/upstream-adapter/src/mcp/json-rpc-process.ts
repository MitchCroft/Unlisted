import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { leftAFolder, sandboxRefusal, type SandboxCommand } from '../sandbox/index.js';
import { UpstreamMcpError } from './errors.js';
import { isObject, notUnderstood } from './messages.js';

/** In characters. The launcher says in one short line why it did not start a job. */
const MOST_ERRORS_KEPT = 4_096;

/** In characters. The largest real answer seen, 500 letters written at once, is 174 thousand. */
const LARGEST_ANSWER = 16 * 1024 * 1024;

interface RequestOptions {
  /** Names the request in errors. */
  readonly what: string;
  readonly timeoutMs: number;
}

interface PendingRequest {
  readonly id: number;
  readonly what: string;
  readonly timer: NodeJS.Timeout;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: UpstreamMcpError) => void;
}

/**
 * A subprocess that answers JSON-RPC requests on its standard output, one line each. After the
 * first failure it is stopped, and every later request fails the same way.
 *
 * Only the process itself is stopped, not a process it may have started. Upstream's one such
 * process, the password manager's helper, is not used when the password comes from the environment.
 */
export class JsonRpcProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly ended: Promise<void>;
  private pending: PendingRequest | undefined;
  private failure: UpstreamMcpError | undefined;
  private stopping = false;
  private lastId = 0;
  private partialLine: string[] = [];
  private partialLength = 0;
  /** What was written to the error output before the first answer. Undefined from that answer on. */
  private firstErrors: string | undefined = '';
  /** Whether the launcher left a folder in the job's folder as it is. Complete once the process has ended. */
  leftAFolder = false;

  constructor(
    command: SandboxCommand,
    environment: Readonly<Record<string, string>>,
    workingDirectory: string,
    private readonly stopGraceMs: number,
  ) {
    try {
      this.child = spawn(command.program, command.args, {
        cwd: workingDirectory,
        env: environment,
        stdio: 'pipe',
      });
    } catch {
      // Node quotes the variable it refuses, which can be the password, so its error is dropped.
      throw notStarted(command, 'invalid settings');
    }
    this.ended = new Promise((resolve) => {
      this.child.once('close', (code, signal) => {
        this.fail(this.withoutSandbox(code) ?? stopped(code, signal));
        resolve();
      });
      this.child.once('error', (error: NodeJS.ErrnoException) => {
        if (this.child.pid !== undefined) return;
        this.fail(notStarted(command, error.code ?? 'unknown error'));
        resolve();
      });
    });
    // When upstream stops early its exit says why; the broken pipe does not.
    this.child.stdin.on('error', () => undefined);
    // All of it is read, so a full pipe never blocks upstream. It can hold personal details, so nothing
    // is kept after the first answer, and nothing but the launcher's own words goes on from here.
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      // The launcher writes this in one piece, before upstream can write anything.
      this.leftAFolder ||= leftAFolder(chunk);
      if (this.firstErrors === undefined) return;
      this.firstErrors = (this.firstErrors + chunk).slice(0, MOST_ERRORS_KEPT);
    });
    this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      this.firstErrors = undefined;
      this.receive(chunk);
    });
  }

  request(method: string, params: object, { what, timeoutMs }: RequestOptions): Promise<unknown> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    if (this.pending !== undefined) {
      return Promise.reject(new Error(`Upstream takes one call at a time (asked for ${what})`));
    }
    this.lastId += 1;
    const id = this.lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(
          new UpstreamMcpError(
            'timeout',
            `Upstream did not finish ${what} within ${String(timeoutMs)} ms`,
          ),
        );
      }, timeoutMs);
      this.pending = { id, what, timer, resolve, reject };
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string): void {
    this.write({ jsonrpc: '2.0', method });
  }

  /** Stops the process now, whatever it is doing. A request that waits fails. */
  cancel(): void {
    this.fail(
      new UpstreamMcpError('cancelled', 'Upstream was told to stop before it had finished'),
    );
  }

  /** Lets the process finish, or stops it if it takes too long. Never throws. */
  async close(): Promise<void> {
    this.child.stdin.end();
    const timer = setTimeout(() => {
      this.stop();
    }, this.stopGraceMs);
    await this.ended;
    clearTimeout(timer);
  }

  /**
   * That the launcher did not start upstream, if that is how it looks. A job can look the same, so this
   * is never taken for proof that upstream did nothing. After the first answer it is out of the question.
   */
  private withoutSandbox(code: number | null): UpstreamMcpError | undefined {
    if (this.firstErrors === undefined) return undefined;
    const refusal = sandboxRefusal(code, this.firstErrors);
    if (refusal === undefined) return undefined;
    return new UpstreamMcpError(
      'no-sandbox',
      `The job was not started, because it could not be limited: ${refusal.reason}`,
      refusal.outcome === 'no-support' ? 'JOB-01' : 'JOB-02',
    );
  }

  private write(message: object): void {
    // Python reads its input in the character set of the locale, so only ASCII is safe.
    const line = JSON.stringify(message).replace(
      /[\u0080-\uffff]/g,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    this.child.stdin.write(`${line}\n`);
  }

  private receive(chunk: string): void {
    if (this.failure !== undefined) return;
    // Only the new chunk is searched, so a long line costs no more than its length.
    const [first = '', ...others] = chunk.split('\n');
    this.keepPart(first);
    for (const next of others) {
      const line = this.partialLine.join('');
      this.partialLine = [];
      this.partialLength = 0;
      this.receiveLine(line);
      this.keepPart(next);
    }
  }

  private keepPart(part: string): void {
    this.partialLine.push(part);
    this.partialLength += part.length;
    if (this.partialLength > LARGEST_ANSWER) {
      this.partialLine = [];
      this.fail(
        new UpstreamMcpError(
          'protocol',
          `Upstream's answer to ${this.pending?.what ?? 'nothing it was asked'} is too large`,
        ),
      );
    }
  }

  private receiveLine(line: string): void {
    if (this.failure !== undefined) return;
    const { pending } = this;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      message = undefined;
    }
    if (
      pending === undefined ||
      !isObject(message) ||
      message['id'] !== pending.id ||
      !('result' in message)
    ) {
      this.fail(notUnderstood(pending?.what ?? 'nothing it was asked'));
      return;
    }
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.resolve(message['result']);
  }

  private fail(error: UpstreamMcpError): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    if (this.pending !== undefined) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = undefined;
    }
    this.stop();
  }

  private stop(): void {
    if (this.stopping) return;
    this.stopping = true;
    // An interrupt lets Python remove the temporary copy of the person's data it may be writing.
    this.child.kill('SIGINT');
    const timer = setTimeout(() => {
      this.child.kill('SIGKILL');
      // Something upstream started could still hold these open, and "close" waits for them.
      this.child.stdout.destroy();
      this.child.stderr.destroy();
    }, this.stopGraceMs);
    void this.ended.then(() => {
      clearTimeout(timer);
    });
  }
}

function notStarted({ program }: SandboxCommand, why: string): UpstreamMcpError {
  return new UpstreamMcpError('start', `Could not start ${program}: ${why}`, 'JOB-02');
}

function stopped(code: number | null, signal: string | null): UpstreamMcpError {
  const how = signal ?? `exit code ${String(code)}`;
  return new UpstreamMcpError('stopped', `Upstream stopped before it answered (${how})`);
}
