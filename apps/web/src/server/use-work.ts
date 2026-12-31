import { useEffect, useRef, useState } from 'react';
import { ROUTES, type JobKind, type RunAnswer } from '@unlisted/core';
import { EACH_SECOND } from './use-look-again.js';
import { useServer } from './use-server.js';

/** Work that a page waits for. */
export interface AwaitedWork {
  readonly kinds: readonly JobKind[];
  /**
   * True: each job is about letters of its own, so all have to be a success. Otherwise a later one makes up
   * for one that failed.
   */
  readonly eachCounts: boolean;
  /**
   * The server said that this is being done. If no such work is there, it has just ended, so the page looks
   * each time. Without it, the page looks only once then.
   */
  readonly isSure: boolean;
}

/** How work ended. `none` when there was no such work. */
export type WorkEnd = 'done' | 'failed' | 'none';

/** `runs` come as the server gives them, the newest first. Undefined while one is on. */
export function endOfWork(
  runs: readonly RunAnswer[],
  { eachCounts, kinds }: Pick<AwaitedWork, 'eachCounts' | 'kinds'>,
  /** Those that the page has seen at work. */
  seen: ReadonlySet<string> = new Set(),
): WorkEnd | undefined {
  const its = runs.filter(({ kind }) => kinds.includes(kind));
  if (its.some(isAtWork)) return undefined;
  const those = its.filter(({ id }) => seen.has(id));
  const count = eachCounts && those.length > 0 ? those : its.slice(0, 1);
  if (count.length === 0) return 'none';
  return count.every(({ state }) => state === 'done') ? 'done' : 'failed';
}

const isAtWork = ({ state }: RunAnswer): boolean => state === 'queued' || state === 'running';

/**
 * Asks each second whether work of these kinds goes on for a person, no matter who began it. When there is
 * none, it calls `onOver` with how it ended. Undefined until that is known. Nothing is asked while `awaited`
 * is undefined.
 */
export function useWork(
  personId: string,
  awaited: AwaitedWork | undefined,
  onOver: (end: WorkEnd) => Promise<unknown>,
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
    const work = JSON.parse(what) as AwaitedWork;
    const atWork = new Set<string>();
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
        const { runs } = sent.answer;
        for (const run of runs) if (isAtWork(run)) atWork.add(run.id);
        const end = endOfWork(runs, work, atWork);
        const isOn = end === undefined;
        if (isOn) hasLooked = false;
        else if (work.isSure || !hasLooked) {
          hasLooked = true;
          await over.current(end);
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
