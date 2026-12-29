import { access, constants, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Logger } from '@unlisted/core';
import { buildJobEnvironment, type JobEnvironmentInput } from '../job-environment.js';
import { UpstreamMcpError } from './errors.js';
import { JsonRpcProcess, type McpCommand } from './json-rpc-process.js';
import { parseToolList, parseToolResult, type McpTool, type ToolResult } from './messages.js';

/**
 * How to start upstream's MCP server with the Python that has upstream installed. The path must be
 * absolute: jobs start in a person's folder, so any other could run a program found there.
 */
export function upstreamMcpCommand(python: string): McpCommand {
  if (!isAbsolute(python)) {
    throw new Error(`The path to upstream's Python must be an absolute path, not "${python}"`);
  }
  // -I keeps the current folder and Python's own environment variables from replacing the package.
  return { program: python, args: ['-I', '-m', 'fuck_data_brokers', 'mcp'] };
}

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
}

export interface UpstreamMcpClientOptions {
  readonly command: McpCommand;
  readonly logger: Logger;
  /** How long starting up and each call may take. */
  readonly timeoutMs?: number;
  /** How long the server gets to stop by itself before it is killed. */
  readonly stopGraceMs?: number;
}

/**
 * Runs upstream's MCP server for one job (docs/design.md, Integration rules). It does not check the
 * upstream version, hold the person's lock or ask for consent: its caller does.
 */
export class UpstreamMcpClient {
  private readonly timeoutMs: number;
  private readonly stopGraceMs: number;

  constructor(private readonly options: UpstreamMcpClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.stopGraceMs = options.stopGraceMs ?? 5_000;
  }

  /**
   * Starts a server, does the work and stops the server. It settles only once the process has
   * ended, so the caller can then let another job use the same folder. The person's folder must
   * exist: upstream would take a missing one, such as an unmounted volume, for a new person.
   */
  async withSession<T>(
    job: JobEnvironmentInput,
    work: (session: McpSession) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.runSession(job, work);
    } catch (error) {
      if (error instanceof UpstreamMcpError) {
        this.options.logger.warn('Upstream job failed', {
          failure: error.failure,
          reason: error.message,
        });
      }
      throw error;
    }
  }

  private async runSession<T>(
    job: JobEnvironmentInput,
    work: (session: McpSession) => Promise<T>,
  ): Promise<T> {
    const { command, logger } = this.options;
    const environment = buildJobEnvironment(job);
    if (!(await canEnter(job.home))) {
      // The path names the person, so it is left out.
      throw new UpstreamMcpError(
        'folder',
        "Upstream was not started: the person's folder is missing or cannot be opened",
      );
    }
    const server = new JsonRpcProcess(command, environment, job.home, this.stopGraceMs);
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
      });
    } finally {
      await server.close();
    }
  }
}

async function canEnter(folder: string): Promise<boolean> {
  try {
    await access(folder, constants.X_OK);
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}
