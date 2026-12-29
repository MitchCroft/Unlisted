import type { UpstreamStateView } from './state-view.js';

/** Stub: the tests describe the behaviour, which follows in the next commit. */
export function readUpstreamState(_home: string): Promise<UpstreamStateView> {
  return Promise.resolve({ requests: [], queuedMail: [] });
}
