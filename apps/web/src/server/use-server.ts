import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AnswerOf, Asks, ErrorAnswer, Route } from '@unlisted/core';
import type { Failure } from '../ui/index.js';
import type { Sent, Server } from './send.js';

/** `SignedIn` gives it. A test gives one that asks the pretend server. */
export const ServerContext = createContext<Server | undefined>(undefined);

export function useServer(): Server {
  const server = useContext(ServerContext);
  if (server === undefined) throw new Error('This has to be inside SignedIn');
  return server;
}

/** What a screen shows, and how it is doing. */
export type Loaded<Answer> =
  | { readonly state: 'loading' }
  | {
      readonly state: 'failed';
      readonly failure: Failure;
      /** What the server said, if it was the server. */
      readonly error: ErrorAnswer | undefined;
      readonly again: () => void;
    }
  | {
      readonly state: 'there';
      readonly answer: Answer;
      /** Asks once more. This answer stays until there is a newer one, also when that fails. */
      readonly again: () => void;
    };

/**
 * Asks the server for what a screen shows, and again when `asks` changes. Nothing is asked while `asks` is
 * undefined. Show the result with `WhenLoaded`.
 */
export function useAnswer<R extends Route>(
  route: R,
  asks: Asks<R> | undefined,
): Loaded<AnswerOf<R>> {
  const server = useServer();
  // As text, because a screen makes a new object each time that it is drawn.
  const question = asks === undefined ? undefined : JSON.stringify(asks);
  const [count, setCount] = useState(0);
  const [got, setGot] = useState<{ readonly to: string; readonly sent: Sent<AnswerOf<R>> }>();
  const again = useCallback(() => {
    setGot((before) => (before?.sent.ok === true ? before : undefined));
    setCount((before) => before + 1);
  }, []);

  useEffect(() => {
    if (question === undefined) return;
    const given = new AbortController();
    void server.send(route, JSON.parse(question) as Asks<R>, given.signal).then((sent) => {
      if (given.signal.aborted) return;
      setGot((before) =>
        !sent.ok && before?.to === question && before.sent.ok ? before : { to: question, sent },
      );
    });
    return () => {
      given.abort();
    };
  }, [server, route, question, count]);

  // What came for another question is not shown, not even for a moment.
  if (got === undefined || got.to !== question) return { state: 'loading' };
  const { sent } = got;
  return sent.ok
    ? { state: 'there', answer: sent.answer, again }
    : { state: 'failed', failure: sent.failure, error: sent.error, again };
}

export interface Saving {
  readonly saving: boolean;
  /** Of the last try. */
  readonly failure: Failure | undefined;
  /**
   * Does the work, unless some is being done already. What it returns is shown as a failure, so return
   * nothing where the screen says itself what is wrong.
   */
  readonly save: (work: () => Promise<Failure | undefined>) => void;
  /** Takes the failure away, such as when somebody types again. */
  readonly forget: () => void;
}

/** For everything that changes something: one at a time, however often somebody presses. */
export function useSaving(): Saving {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const busy = useRef(false);
  const save = useCallback((work: () => Promise<Failure | undefined>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailure(undefined);
    void work()
      .then(setFailure)
      .finally(() => {
        busy.current = false;
        setSaving(false);
      });
  }, []);
  const forget = useCallback(() => {
    setFailure(undefined);
  }, []);
  return { saving, failure, save, forget };
}
