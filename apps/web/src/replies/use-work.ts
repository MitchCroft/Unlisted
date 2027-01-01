import { useCallback } from 'react';
import type { RunAnswer } from '@unlisted/core';
import type { No } from '../letters/refused.js';
import type { Sent } from '../server/send.js';
import { useFollow } from '../server/use-follow.js';
import { isLost } from './look.js';

/** What came of something that the server does a while after it is asked. */
export type Came =
  /** The server said why it does not do it. */
  | { readonly kind: 'refused'; readonly no: No }
  /** Nobody knows whether it was done. */
  | { readonly kind: 'lost' }
  | { readonly kind: 'ended'; readonly run: RunAnswer };

/** Waits for the end of what was asked for, and tells a no apart from an answer that got lost. */
export function useWork(personId: string): (sent: Promise<Sent<RunAnswer>>) => Promise<Came> {
  const follow = useFollow(personId);
  return useCallback(
    async (asked) => {
      const sent = await asked;
      if (!sent.ok) return isLost(sent) ? { kind: 'lost' } : { kind: 'refused', no: sent };
      const run = await follow(sent.answer);
      return run === undefined ? { kind: 'lost' } : { kind: 'ended', run };
    },
    [follow],
  );
}
