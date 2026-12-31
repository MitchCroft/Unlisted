import type { Timers } from '@unlisted/core';

/** For tests with a real upstream, which waits in real time. */
export const REAL_TIMERS: Timers = {
  now: () => performance.now(),
  after: (milliseconds, callback) => {
    const timer = setTimeout(callback, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};
