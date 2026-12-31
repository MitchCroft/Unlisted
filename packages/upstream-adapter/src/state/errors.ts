import { UpstreamError } from '@unlisted/core';

/**
 * `state.json` is there but is not a usable state. Upstream refuses to run from such a file, so the
 * app must not treat it as empty: that would forget letters already sent. The message never quotes
 * the file, because it holds personal data.
 */
export class DamagedStateError extends UpstreamError {
  constructor(
    /** What is wrong with it. */
    readonly why: string,
  ) {
    super('unreadable-record', `The upstream state file cannot be read: ${why}`);
    this.name = 'DamagedStateError';
  }
}
