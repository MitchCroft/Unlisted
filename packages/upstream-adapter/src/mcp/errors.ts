export type UpstreamMcpFailure =
  | 'folder'
  | 'start'
  | 'timeout'
  | 'stopped'
  | 'protocol'
  /** The app told the job to stop. */
  | 'cancelled';

/**
 * Upstream's MCP server could not be used. The message never holds anything upstream printed,
 * because that can contain personal details, so it is safe to log.
 */
export class UpstreamMcpError extends Error {
  constructor(
    readonly failure: UpstreamMcpFailure,
    message: string,
  ) {
    super(message);
    this.name = 'UpstreamMcpError';
  }
}
