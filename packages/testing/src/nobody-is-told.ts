import type { Holds } from '@unlisted/core';

/** For tests that are not about the message to the admins when the work for a person stops. */
export const nobodyIsTold: Holds = {
  stopped: () => Promise.resolve(),
  over: () => Promise.resolve(),
};
