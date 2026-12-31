import { useCallback, useEffect, useRef } from 'react';
import { ROUTES, type RunAnswer } from '@unlisted/core';
import { EACH_SECOND } from './use-look-again.js';
import { useServer } from './use-server.js';

const isOver = ({ state }: RunAnswer): boolean => state !== 'queued' && state !== 'running';

/**
 * For something that the server has only begun. Give it what the server answered: it asks each second until
 * that is over, and says how it ended. Undefined when nobody knows any more. When the page is gone it stops
 * asking, and never answers.
 */
export function useFollow(personId: string): (run: RunAnswer) => Promise<RunAnswer | undefined> {
  const server = useServer();
  const timers = useRef(new Set<ReturnType<typeof setInterval>>());
  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const timer of all) clearInterval(timer);
      all.clear();
    };
  }, []);
  return useCallback(
    (begun) =>
      new Promise((resolve) => {
        if (isOver(begun)) {
          resolve(begun);
          return;
        }
        let isAsking = false;
        const ask = async () => {
          if (isAsking) return;
          isAsking = true;
          const sent = await server.send(ROUTES.runs, { params: { personId } });
          isAsking = false;
          // Without an answer it may well go on, so the page keeps asking.
          if (!sent.ok) return;
          const now = sent.answer.runs.find(({ id }) => id === begun.id);
          if (now !== undefined && !isOver(now)) return;
          clearInterval(timer);
          timers.current.delete(timer);
          resolve(now);
        };
        const timer = setInterval(() => void ask(), EACH_SECOND);
        timers.current.add(timer);
      }),
    [server, personId],
  );
}
