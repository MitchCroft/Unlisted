import { ProblemError, type ProblemCode } from '@unlisted/core';

export type UpstreamMcpFailure =
  | 'folder'
  | 'start'
  /** The launcher did not start the job, because its limits could not be set. */
  | 'no-sandbox'
  | 'timeout'
  | 'stopped'
  | 'protocol'
  /** The app told the job to stop. */
  | 'cancelled';

/**
 * Upstream's MCP server could not be used. The message never holds anything upstream printed,
 * because that can contain personal details, so it is safe to log.
 */
export class UpstreamMcpError extends ProblemError {
  constructor(
    readonly failure: UpstreamMcpFailure,
    message: string,
    problemCode: ProblemCode = 'APP-01',
  ) {
    super(problemCode, message);
    this.name = 'UpstreamMcpError';
  }
}
