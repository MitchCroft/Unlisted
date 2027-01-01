import { useCallback, useState } from 'react';
import { useLookAgain } from './use-look-again.js';
import type { Again } from './use-server.js';

/**
 * For a page that knows that it is older than what the server has. One request can get lost, so this asks
 * every few seconds until an answer has come.
 */
export function useCatchUp(again: Again | undefined): {
  /** The last time failed, so what is on the page may not be so any more. */
  readonly isBehind: boolean;
  readonly catchUp: Again;
} {
  const [state, setState] = useState<'asking' | 'failed'>();
  const ask = useCallback<Again>(async () => {
    const failure = await again?.();
    setState(failure === undefined ? undefined : 'failed');
    return failure;
  }, [again]);
  useLookAgain(state !== undefined, ask);
  const catchUp = useCallback<Again>(() => {
    // What is there stays while it asks, because that is mostly over at once.
    setState((before) => before ?? 'asking');
    return ask();
  }, [ask]);
  return { isBehind: state === 'failed', catchUp };
}
