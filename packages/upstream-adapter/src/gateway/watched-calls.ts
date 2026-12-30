import type { RecordSeen, UpstreamRuns } from '@unlisted/core';
import type { McpSession } from '../mcp/index.js';
import type { OpenedFolder } from './job.js';
import { readRecord } from './read-record.js';

/**
 * Tells `UpstreamRuns` of each call in one session, with the record right before and right after it. The
 * folder is checked each time as well, all without the database.
 *
 * Upstream only changes its record during a call. When a call ends without an answer, that can go on
 * until the process has ended, so the record is read after that.
 */
export class WatchedCalls {
  private isUnderway = false;

  constructor(
    private readonly folder: OpenedFolder,
    private readonly runs: UpstreamRuns,
  ) {}

  /** For one call at a time, as upstream works. */
  around(session: McpSession): McpSession {
    return {
      listTools: (options) => session.listTools(options),
      callTool: async (...call) => {
        this.runs.starts(this.folder.personId, (await this.look()).fingerprint);
        this.isUnderway = true;
        const result = await session.callTool(...call);
        await this.callEnded();
        return result;
      },
    };
  }

  /** Call it when the process has ended. Never fails. */
  async sessionEnded(): Promise<void> {
    if (this.isUnderway) await this.callEnded();
  }

  private async callEnded(): Promise<void> {
    const left = await this.look().then(
      ({ fingerprint }): RecordSeen => ({ fingerprint }),
      (error: unknown): RecordSeen => ({ error }),
    );
    this.isUnderway = false;
    this.runs.ended(this.folder.personId, left);
  }

  private async look(): ReturnType<typeof readRecord> {
    await this.folder.checkAgain();
    return readRecord(this.folder);
  }
}
