import type { StopSignal } from '@unlisted/core';

/** For a caller that never tells its job to stop. */
export const NEVER_STOPS: StopSignal = {
  aborted: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
