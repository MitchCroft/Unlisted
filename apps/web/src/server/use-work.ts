import { useEffect, useRef, useState } from 'react';
import { ROUTES, type JobKind } from '@unlisted/core';
import { EACH_SECOND } from './use-look-again.js';
import { useServer } from './use-server.js';

/** Work that a page waits for. */
export interface AwaitedWork {
  readonly kinds: readonly JobKind[];
  /**
   * The server said that this is being done. If no such work is there, it has just ended, so the page looks
   * each time. Without it, the page looks only once then.
   */
  readonly isSure: boolean;
}

/**
 * Asks each second whether work of these kinds goes on for a person, no matter who began it, and calls
 * `onOver` when there is none. Undefined until that is known. Nothing is asked while `awaited` is undefined.
 */
export function useWork(
  personId: string,
  awaited: AwaitedWork | undefined,
  onOver: () => Promise<unknown>,
): boolean | undefined {
  const server = useServer();
  const [seen, setSeen] = useState<{ readonly of: string; readonly isOn: boolean }>();
  const over = useRef(onOver);
  useEffect(() => {
    over.current = onOver;
  });
  // As text, because a page makes a new object each time that it is drawn.
  const what = awaited === undefined ? undefined : JSON.stringify(awaited);
  useEffect(() => {
    if (what === undefined) return;
    const { isSure, kinds } = JSON.parse(what) as AwaitedWork;
    let hasLeft = false;
    const isHere = () => !hasLeft;
    let isLooking = false;
    let hasLooked = false;
    const look = async () => {
      if (isLooking) return;
      isLooking = true;
      const sent = await server.send(ROUTES.runs, { params: { personId } });
      // Without an answer it may well go on, so the page keeps asking.
      if (sent.ok && isHere()) {
        const isOn = sent.answer.runs.some(
          ({ kind, state }) => kinds.includes(kind) && (state === 'queued' || state === 'running'),
        );
        if (isOn) hasLooked = false;
        else if (isSure || !hasLooked) {
          hasLooked = true;
          await over.current();
        }
        // After the page has looked, so that it offers nothing that is not needed any more.
        if (isHere()) setSeen({ of: what, isOn });
      }
      isLooking = false;
    };
    void look();
    const timer = setInterval(() => void look(), EACH_SECOND);
    return () => {
      hasLeft = true;
      clearInterval(timer);
      setSeen(undefined);
    };
  }, [server, personId, what]);
  return seen !== undefined && seen.of === what ? seen.isOn : undefined;
}
