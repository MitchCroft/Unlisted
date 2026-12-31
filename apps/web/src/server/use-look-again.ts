import { useEffect, useState } from 'react';
import type { Again } from './use-server.js';

const EVERY = 5000;
/** For what takes seconds and somebody watches. */
export const EACH_SECOND = 1000;

/**
 * Asks again every few seconds while something is going on, and says whether the last time failed. What
 * is on the page stays there, so a screen shows a word about it.
 */
export function useLookAgain(isRunning: boolean, again: Again | undefined, every = EVERY): boolean {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!isRunning || again === undefined) return;
    let isLooking = false;
    let isOver = false;
    const timer = setInterval(() => {
      // A server that is slow is not asked twice at once.
      if (isLooking) return;
      isLooking = true;
      void again().then((failure) => {
        isLooking = false;
        if (!isOver) setFailed(failure !== undefined);
      });
    }, every);
    return () => {
      isOver = true;
      clearInterval(timer);
      setFailed(false);
    };
  }, [isRunning, again, every]);
  return failed;
}
