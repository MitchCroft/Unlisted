import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { UpstreamMcpError } from './errors.js';
import { isObject, notUnderstood } from './messages.js';

/** A program and its arguments. Never put a secret here: other users can list running commands. */
export interface McpCommand {
  readonly program: string;
  readonly args: readonly string[];
}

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

  constructor(
    command: McpCommand,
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
      throw new UpstreamMcpError('start', `Could not start ${command.program}: invalid settings`);
    }
    this.ended = new Promise((resolve) => {
      this.child.once('close', (code, signal) => {
        this.fail(
          new UpstreamMcpError(
            'stopped',
            `Upstream stopped before it answered (${signal ?? `exit code ${String(code)}`})`,
          ),
        );
        resolve();
      });
      this.child.once('error', (error: NodeJS.ErrnoException) => {
        if (this.child.pid !== undefined) return;
        this.fail(
          new UpstreamMcpError(
            'start',
            `Could not start ${command.program}: ${error.code ?? 'unknown error'}`,
          ),
        );
        resolve();
      });
    });
    // When upstream stops early its exit says why; the broken pipe does not.
    this.child.stdin.on('error', () => undefined);
    // Read, so a full pipe never blocks upstream, but not kept: it can hold personal details.
    this.child.stderr.resume();
    this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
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
