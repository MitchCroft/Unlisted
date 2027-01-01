import { access, constants, stat } from 'node:fs/promises';
import { problemCodeOf, UpstreamError, type Logger, type StopSignal } from '@unlisted/core';
import { buildJobEnvironment, type JobEnvironmentInput } from '../job-environment.js';
import { upstreamCommand, type SandboxCommand, type SandboxedUpstream } from '../sandbox/index.js';
import { codeOf } from '../state/state-file.js';
import { UpstreamMcpError } from './errors.js';
import { JsonRpcProcess } from './json-rpc-process.js';
import { parseToolList, parseToolResult, type McpTool, type ToolResult } from './messages.js';

/**
 * Gives the command for one job, from the environment that the job gets. It depends on that environment
 * which files and ports the job may use.
 */
export type JobCommand = (environment: Readonly<Record<string, string>>) => SandboxCommand;

/** Starts upstream's MCP server through the launcher, which limits what the job can do. */
export function upstreamMcpCommand(upstream: SandboxedUpstream): JobCommand {
  const server = { kind: 'module', name: 'fuck_data_brokers', arguments: ['mcp'] } as const;
  return (environment) => upstreamCommand(upstream, server, environment);
}

/**
 * How long a server gets to stop by itself before it is killed. When the app stops, it gives a job 6.5
 * seconds to end (`stopWithinMs` in packages/jobs), and this has to leave some of that over.
 */
export const STOP_GRACE_MS = 3_000;

/** Every upstream tool takes text, also for numbers ("20") and choices ("yes"). */
export type ToolArguments = Readonly<Record<string, string>>;

export interface CallOptions {
  /** Replaces the client's own limit. Upstream pauses two seconds between letters it sends. */
  readonly timeoutMs?: number;
}

/** One running MCP server. It answers one call at a time, and is unusable after a failure. */
export interface McpSession {
  listTools(options?: CallOptions): Promise<readonly McpTool[]>;
  callTool(name: string, args?: ToolArguments, options?: CallOptions): Promise<ToolResult>;
  /**
   * Interrupts upstream in the middle of a call, and ends the session with that. The call fails with `why`,
   * which the log does not hear of here. Gives whether the interrupt went out. False, with nothing done,
   * when no call is under way, or when upstream is being stopped already.
   */
  interrupt(why: Error): boolean;
}

export interface UpstreamMcpClientOptions {
  /** `upstreamMcpCommand` gives it. */
  readonly command: JobCommand;
  readonly logger: Logger;
  /** How long starting up and each call may take. */
  readonly timeoutMs?: number;
  /** Replaces `STOP_GRACE_MS`. */
  readonly stopGraceMs?: number;
}

/**
 * Runs upstream's MCP server for one job (docs/design.md, Integration rules). It does not check the
 * upstream version, hold the person's lock or ask for consent: its caller does.
 */
export class UpstreamMcpClient {
  private readonly timeoutMs: number;
  private readonly stopGraceMs: number;
  /** The folders of people for whom the log says already that a folder in there was left as it is. */
  private readonly saidLeft = new Set<string>();
  /** The same for files of an earlier job. */
  private readonly saidStillThere = new Set<string>();
  /** The same for an error that ended the look for them. */
  private readonly saidFailed = new Set<string>();

  constructor(private readonly options: UpstreamMcpClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.stopGraceMs = options.stopGraceMs ?? STOP_GRACE_MS;
  }

  /**
   * Starts a server, does the work and stops the server. It settles only once the process has
   * ended, so the caller can then let another job use the same folder. The person's folder must
   * exist: upstream would take a missing one, such as an unmounted volume, for a new person.
   *
   * After `stop` it still settles only once the process has ended, and that is soon. When the work was
   * done by then, its result stands.
   */
  async withSession<T>(
    job: JobEnvironmentInput,
    work: (session: McpSession) => Promise<T>,
    stop: StopSignal,
  ): Promise<T> {
    try {
      return await this.runSession(job, work, stop);
    } catch (error) {
      // Neither message has anything from upstream or from a library in it.
      if (error instanceof UpstreamMcpError || error instanceof UpstreamError) {
        const problemCode = problemCodeOf(error);
        this.options.logger.warn('Upstream job failed', {
          failure: error instanceof UpstreamError ? error.problem : error.failure,
          reason: error.message,
          // The general code would say no more than the message.
          ...(problemCode === 'APP-01' ? {} : { problemCode }),
        });
      }
      throw error;
    }
  }

  private async runSession<T>(
    job: JobEnvironmentInput,
    work: (session: McpSession) => Promise<T>,
    stop: StopSignal,
  ): Promise<T> {
    const { logger } = this.options;
    const environment = buildJobEnvironment(job);
    const command = this.options.command(environment);
    const refusal = await refusalToEnter(job.home);
    if (refusal !== undefined) {
      // The path names the person, so it is left out.
      throw new UpstreamMcpError(
        'folder',
        `Upstream was not started: the person's folder is missing or cannot be opened (${refusal})`,
      );
    }
    if (stop.aborted) {
      throw new UpstreamMcpError('cancelled', 'Upstream was not started: the job was told to stop');
    }
    const server = new JsonRpcProcess(command, environment, job.home, {
      stopGraceMs: this.stopGraceMs,
      logger,
    });
    const cancel = (): void => {
      server.cancel();
    };
    stop.addEventListener('abort', cancel, { once: true });
    try {
      await server.request(
        'initialize',
        {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'unlisted', version: '0' },
        },
        { what: 'starting up', timeoutMs: this.timeoutMs },
      );
      server.notify('notifications/initialized');
      return await work({
        listTools: async ({ timeoutMs = this.timeoutMs } = {}) =>
          parseToolList(
            await server.request('tools/list', {}, { what: 'listing its tools', timeoutMs }),
          ),
        callTool: async (name, args = {}, { timeoutMs = this.timeoutMs } = {}) => {
          const result = parseToolResult(
            name,
            await server.request(
              'tools/call',
              { name, arguments: args },
              { what: name, timeoutMs },
            ),
          );
          logger.info('Upstream tool finished', { tool: name, ok: result.ok });
          return result;
        },
        interrupt: (why) => server.interrupt(why),
      });
    } finally {
      await server.close();
      stop.removeEventListener('abort', cancel);
      const { removed, stillThere, failed } = server.leftOver;
      if (removed > 0) {
        logger.info("Removed files that an earlier job had left in a person's folder", {
          files: removed,
        });
      }
      this.sayOnce(
        this.saidStillThere,
        job.home,
        stillThere > 0,
        "Files that an earlier job left in a person's folder are still there, because they cannot be removed or another run may still use them. Jobs go on, because they do not use them",
        { files: stillThere },
      );
      this.sayOnce(
        this.saidFailed,
        job.home,
        failed,
        "An error ended the look for files that an earlier job may have left in a person's folder, so some can still be there. Jobs go on, because they do not use them",
      );
      this.sayOnce(
        this.saidLeft,
        job.home,
        server.leftAFolder,
        "The app may not change a folder inside a person's folder, so it was left as it is. Jobs go on, because they do not use it",
      );
    }
  }

  /** Warns once for each person, until a job finds nothing like that any more. */
  private sayOnce(
    said: Set<string>,
    home: string,
    isSo: boolean,
    message: string,
    fields: Readonly<Record<string, unknown>> = {},
  ): void {
    if (!isSo) {
      said.delete(home);
    } else if (!said.has(home)) {
      said.add(home);
      this.options.logger.warn(message, fields);
    }
  }
}

/** The system's code for why nothing can start in the folder. Its own text would repeat the path. */
async function refusalToEnter(folder: string): Promise<string | undefined> {
  try {
    if (!(await stat(folder)).isDirectory()) return 'ENOTDIR';
    await access(folder, constants.X_OK);
    return undefined;
  } catch (error) {
    return codeOf(error) ?? 'unknown error';
  }
}
