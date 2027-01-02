import type { UpstreamRecord, UpstreamRuns } from '@unlisted/core';
import type { CallOptions, McpSession, ToolArguments, ToolResult } from '../mcp/index.js';
import { savedNothing } from './failures.js';
import type { OpenedFolder } from './job.js';
import { readOwnRecord, readRecord } from './read-record.js';

/** A session in a person's folder, in which a call can be refused before it is made. */
export interface FolderSession extends McpSession {
  callTool(name: string, args?: ToolArguments, options?: FolderCallOptions): Promise<ToolResult>;
}

export interface FolderCallOptions extends CallOptions {
  /** Runs right before the call, once nothing refuses it any more. Without it, upstream was not called. */
  readonly onStart?: () => void;
  /**
   * `copyRecord` made a copy of the record for this call. It counts when the call leaves a record that
   * cannot be used. Only for the mailbox check: after any other call, a letter could go twice.
   */
  readonly hasCopy?: boolean;
}

interface Underway {
  /** The fingerprint of the record right before the call. */
  readonly before: string | undefined;
  mayCopyCount: boolean;
}

/**
 * Tells `UpstreamRuns` of each call in one session, with the record right before and right after it. The
 * folder is checked each time as well, all without the database.
 *
 * Upstream only changes its record during a call. When a call ends without an answer, that can go on
 * until the process has ended, so the record is read after that.
 */
export class WatchedCalls {
  private underway: Underway | undefined;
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
        const underway = await this.callStarts(options?.hasCopy === true);
        options?.onStart?.();
        const result = await session.callTool(name, args, options);
        // Then whatever is in the folder now is not from this call.
        if (savedNothing(result)) underway.mayCopyCount = false;
        await this.callEnded(underway);
        return result;
      },
      interrupt: (why) => session.interrupt(why),
    };
  }

  /** For upstream that runs for one thing only, which `run` starts and waits for. */
  async whole<T>(run: () => Promise<T>): Promise<T> {
    const underway = await this.callStarts(false);
    return run().finally(() => this.callEnded(underway));
  }

  private async callStarts(mayCopyCount: boolean): Promise<Underway> {
    // What is in the folder counts here, and never a copy. Upstream would go by what is there.
    const { fingerprint: before } = await this.look(readOwnRecord);
    this.runs.starts(this.folder.personId, before);
    const underway = { before, mayCopyCount };
    this.underway = underway;
    return underway;
  }

  /** Call it when the process has ended. Never fails. */
  async sessionEnded(): Promise<void> {
    if (this.underway !== undefined) await this.callEnded(this.underway);
  }

  private async callEnded({ before, mayCopyCount }: Underway): Promise<void> {
    this.left = await this.look((folder) =>
      mayCopyCount ? readRecord(folder, before) : readOwnRecord(folder),
    ).then(
      (record) => ({ record }),
      (error: unknown) => ({ error }),
    );
    this.underway = undefined;
    this.runs.ended(
      this.folder.personId,
      'error' in this.left ? this.left : { fingerprint: this.left.record.fingerprint },
    );
  }

  private async look(read: typeof readOwnRecord): Promise<UpstreamRecord> {
    await this.folder.checkAgain();
    return read(this.folder);
  }
}
