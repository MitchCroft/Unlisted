import type { UpstreamRecord, UpstreamRuns } from '@unlisted/core';
import type { CallOptions, McpSession, ToolArguments, ToolResult } from '../mcp/index.js';
import type { OpenedFolder } from './job.js';
import { readRecord } from './read-record.js';

/** A session in a person's folder, in which a call can be refused before it is made. */
export interface FolderSession extends McpSession {
  callTool(name: string, args?: ToolArguments, options?: FolderCallOptions): Promise<ToolResult>;
}

export interface FolderCallOptions extends CallOptions {
  /** Runs right before the call, once nothing refuses it any more. Without it, upstream was not called. */
  readonly onStart?: () => void;
}

/**
 * Tells `UpstreamRuns` of each call in one session, with the record right before and right after it. The
 * folder is checked each time as well, all without the database.
 *
 * Upstream only changes its record during a call. When a call ends without an answer, that can go on
 * until the process has ended, so the record is read after that.
 */
export class WatchedCalls {
  private isUnderway = false;
  /** What the look right after the last call gave. */
  left: { readonly record: UpstreamRecord } | { readonly error: unknown } | undefined;

  constructor(
    private readonly folder: OpenedFolder,
    private readonly runs: UpstreamRuns,
  ) {}

  /** For one call at a time, as upstream works. */
  around(session: McpSession): FolderSession {
    return {
      listTools: (options) => session.listTools(options),
      callTool: async (name, args, options) => {
        this.runs.starts(this.folder.personId, (await this.look()).fingerprint);
        this.isUnderway = true;
        options?.onStart?.();
        const result = await session.callTool(name, args, options);
        await this.callEnded();
        return result;
      },
      interrupt: (why) => session.interrupt(why),
    };
  }

  /** Call it when the process has ended. Never fails. */
  async sessionEnded(): Promise<void> {
    if (this.isUnderway) await this.callEnded();
  }

  private async callEnded(): Promise<void> {
    this.left = await this.look().then(
      (record) => ({ record }),
      (error: unknown) => ({ error }),
    );
    this.isUnderway = false;
    this.runs.ended(
      this.folder.personId,
      'error' in this.left ? this.left : { fingerprint: this.left.record.fingerprint },
    );
  }

  private async look(): ReturnType<typeof readRecord> {
    await this.folder.checkAgain();
    return readRecord(this.folder);
  }
}
