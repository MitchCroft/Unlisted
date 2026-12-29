import type { Logger } from '@unlisted/core';
import type { JobEnvironmentInput } from '../job-environment.js';
import { UpstreamMcpError } from './errors.js';

/** A program and its arguments. Never put a secret here: other users can list running commands. */
export interface McpCommand {
  readonly program: string;
  readonly args: readonly string[];
}

/** How to start upstream's MCP server with the Python that has upstream installed. */
export function upstreamMcpCommand(python: string): McpCommand {
  return { program: python, args: [] };
}

export interface McpTool {
  readonly name: string;
  readonly required: readonly string[];
}

/** Every upstream tool takes text, also for numbers ("20") and choices ("yes"). */
export type ToolArguments = Readonly<Record<string, string>>;

/**
 * `ok: false` means upstream refused or failed and said why. Both `value` and `reason` can hold
 * personal details, so never log them.
 */
export type ToolResult =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string };

export interface CallOptions {
  readonly timeoutMs?: number;
}

/** One running MCP server. It answers one call at a time. */
export interface McpSession {
  listTools(options?: CallOptions): Promise<readonly McpTool[]>;
  callTool(name: string, args?: ToolArguments, options?: CallOptions): Promise<ToolResult>;
}

export interface UpstreamMcpClientOptions {
  readonly command: McpCommand;
  readonly logger: Logger;
  readonly timeoutMs?: number;
  readonly stopGraceMs?: number;
}

export class UpstreamMcpClient {
  constructor(private readonly options: UpstreamMcpClientOptions) {}

  withSession<T>(
    _job: JobEnvironmentInput,
    _work: (session: McpSession) => Promise<T>,
  ): Promise<T> {
    return Promise.reject(
      new UpstreamMcpError('start', `${this.options.command.program} is not started yet`),
    );
  }
}
