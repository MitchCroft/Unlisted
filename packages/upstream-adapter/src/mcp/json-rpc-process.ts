import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Logger } from '@unlisted/core';
import { leftAFolder, leftOver, sandboxRefusal, type SandboxCommand } from '../sandbox/index.js';
import { UpstreamMcpError, type UpstreamMcpFailure } from './errors.js';
import { isObject, notUnderstood } from './messages.js';

/** In characters. The launcher says in one short line why it did not start a job. */
const MOST_ERRORS_KEPT = 4_096;

/** In characters. The largest real answer seen, 500 letters written at once, is 174 thousand. */
const LARGEST_ANSWER = 16 * 1024 * 1024;

interface JsonRpcProcessOptions {
  /** How long the process gets to end by itself, and again after it was interrupted. */
  readonly stopGraceMs: number;
  /** For what no call can say: how the process ended after the last answer. */
  readonly logger: Logger;
}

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
  readonly reject: (error: Error) => void;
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
  private readonly ended: Promise<BadEnding | undefined>;
  private pending: PendingRequest | undefined;
  private failure: UpstreamMcpError | undefined;
  /** Whether a call ended with that failure, so that its caller knows. */
  private toldACall = false;
  /** Why the process was told to stop, if it was. */
  private stoppedFor: UpstreamMcpFailure | 'too slow' | undefined;
  /** The system's code when it refused a signal to the process. */
  private refused: string | undefined;
  private saidThatItGoesOn = false;
  private lastId = 0;
  private partialLine: string[] = [];
  private partialLength = 0;
  /** What was written to the error output before the first answer. Undefined from that answer on. */
  private firstErrors: string | undefined = '';
  /** Whether the launcher left a folder in the job's folder as it is. Complete once the process has ended. */
  leftAFolder = false;
  /** What the launcher did about files of an earlier job. Complete once the process has ended. */
  leftOver = { removed: 0, stillThere: 0, failed: false };

  constructor(
    command: SandboxCommand,
    environment: Readonly<Record<string, string>>,
    workingDirectory: string,
    private readonly options: JsonRpcProcessOptions,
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
        const ending = this.badEnding(code, signal);
        this.fail(this.withoutSandbox(code) ?? stopped(code, signal));
        resolve(ending);
      });
      // For every error, because Node ends the app when nothing listens. Each refused signal is one.
      this.child.on('error', (error: NodeJS.ErrnoException) => {
        const code = error.code ?? 'unknown error';
        if (this.child.pid !== undefined) {
          this.refused = code;
          return;
        }
        this.fail(notStarted(command, code));
        resolve(undefined);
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
      const { removed, stillThere, failed } = leftOver(chunk);
      this.leftOver.removed ||= removed;
      this.leftOver.stillThere ||= stillThere;
      this.leftOver.failed ||= failed;
      this.firstErrors = (this.firstErrors + chunk).slice(0, MOST_ERRORS_KEPT);
    });
    this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      this.firstErrors = undefined;
      this.receive(chunk);
    });
  }

  request(method: string, params: object, { what, timeoutMs }: RequestOptions): Promise<unknown> {
    if (this.failure !== undefined) {
      this.toldACall = true;
      return Promise.reject(this.failure);
    }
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
    this.fail(toldToStop());
  }

  /**
   * As `cancel`, and the request that waits fails with `why`. Gives whether the process got the interrupt.
   * Does nothing when no request waits.
   */
  interrupt(why: Error): boolean {
    return this.pending !== undefined && this.fail(toldToStop(), why);
  }

  /**
   * Lets the process finish, or stops it if it takes too long. Never throws. The log gets one warning when
   * it ended badly and no call has said so.
   */
  async close(): Promise<void> {
    this.child.stdin.end();
    const timer = setTimeout(() => {
      this.stop('too slow');
    }, this.options.stopGraceMs);
    const ending = await this.ended;
    clearTimeout(timer);
    if (ending === undefined || this.toldACall || this.saidThatItGoesOn) return;
    this.options.logger.warn(
      'Upstream did not end properly after its last answer. All its answers had come',
      { ...ending },
    );
  }

  /** What was wrong with the way it ended, if anything was. For when all calls had their answer. */
  private badEnding(exitCode: number | null, signal: string | null): BadEnding | undefined {
    const end = {
      ...(signal === null ? { exitCode } : { signal }),
      ...(this.refused !== undefined && { refused: this.refused }),
    };
    const { stoppedFor } = this;
    if (stoppedFor === 'protocol') return { ending: 'unasked-output', ...end };
    // That it hung says more than half a line that it left.
    if (stoppedFor !== undefined && signal === 'SIGKILL') return { ending: 'killed', ...end };
    if (stoppedFor === 'too slow') return { ending: 'interrupted', ...end };
    if (this.partialLength > 0) return { ending: 'unasked-output', ...end };
    // If the app itself was in a hurry, an interrupt is no fault of upstream.
    return stoppedFor !== undefined || exitCode === 0 ? undefined : { ending: 'failed', ...end };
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

  /** The request that waits hears `why`. Gives whether the process got an interrupt for this. */
  private fail(error: UpstreamMcpError, why: Error = error): boolean {
    if (this.failure !== undefined) return false;
    this.failure = error;
    if (this.pending !== undefined) {
      clearTimeout(this.pending.timer);
      this.pending.reject(why);
      this.pending = undefined;
      this.toldACall = true;
    }
    return this.stop(error.failure);
  }

  private stop(why: UpstreamMcpFailure | 'too slow'): boolean {
    if (this.stoppedFor !== undefined) return false;
    this.stoppedFor = why;
    // An interrupt lets Python remove the temporary copy of the person's data it may be writing.
    const isOut = this.child.kill('SIGINT');
    let timer = setTimeout(() => {
      this.child.kill('SIGKILL');
      // Something upstream started could still hold these open, and "close" waits for them.
      this.child.stdout.destroy();
      this.child.stderr.destroy();
      timer = setTimeout(() => {
        this.sayThatItGoesOn();
      }, this.options.stopGraceMs);
    }, this.options.stopGraceMs);
    void this.ended.then(() => {
      clearTimeout(timer);
    });
    return isOut;
  }

  /**
   * The system refused the signal, or the process waits for a disk that does not answer. The job must not
   * end before the process, or the next one would use the folder at the same time. So this is all that
   * the log would ever hear of it.
   */
  private sayThatItGoesOn(): void {
    this.saidThatItGoesOn = true;
    this.options.logger.warn(
      'Upstream goes on although the app tried to kill it. Its job, and all others in that folder, wait until it has ended',
      this.refused === undefined ? {} : { refused: this.refused },
    );
  }
}

/** For the log. It holds nothing that upstream printed. */
interface BadEnding {
  readonly ending:
    | 'interrupted'
    | 'killed'
    /** It ended by itself, with an exit code or because of a signal that the app did not send. */
    | 'failed'
    /** It wrote something that nobody had asked for. */
    | 'unasked-output';
  readonly exitCode?: number | null;
  readonly signal?: string;
  readonly refused?: string;
}

const toldToStop = (): UpstreamMcpError =>
  new UpstreamMcpError('cancelled', 'Upstream was told to stop before it had finished');

function notStarted({ program }: SandboxCommand, why: string): UpstreamMcpError {
  return new UpstreamMcpError('start', `Could not start ${program}: ${why}`, 'JOB-02');
}

function stopped(code: number | null, signal: string | null): UpstreamMcpError {
  const how = signal ?? `exit code ${String(code)}`;
  return new UpstreamMcpError('stopped', `Upstream stopped before it answered (${how})`);
}
