import type { JobHold, StopSignal } from '@unlisted/core';

/** For a caller that never tells its job to stop. */
export const NEVER_STOPS: StopSignal = {
  aborted: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

/** A job that nobody takes away. It ends when `stop` says so. */
export const heldUntil = (stop: StopSignal): JobHold => ({
  stop,
  confirm: () => Promise.resolve(!stop.aborted),
});

/** For a caller that never stops its job and never loses it. */
export const HELD: JobHold = heldUntil(NEVER_STOPS);
