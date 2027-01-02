import { useRef, useState } from 'react';
import { ROUTES, type MeaningWord, type PersonLine, type RunAnswer } from '@unlisted/core';
import type { No } from '../letters/refused.js';
import { isLost } from '../replies/look.js';
import { useFollow } from '../server/use-follow.js';
import { useServer } from '../server/use-server.js';
import { texts } from './meaning-texts.js';

/** Why a press did not do all that it says. */
export type NotAll =
  | { readonly kind: 'refused'; readonly no: No }
  /** Nobody knows whether it is noted. */
  | { readonly kind: 'lost' }
  /** It is noted, and the removal tool did not do its part. Without a run nobody knows that. */
  | { readonly kind: 'not-done'; readonly run: RunAnswer | undefined };

/** The last press. It stays when its answer moves to another place of the page. */
export interface Pressed {
  readonly replyId: string;
  readonly meaning: MeaningWord;
  readonly step: 'saying' | 'at-work' | 'over';
  readonly end?: NotAll;
  /** Somebody pressed another one before this one was noted. That one was not sent. */
  readonly isOtherTooEarly?: true;
}

export interface SaysMeaning {
  readonly pressed: Pressed | undefined;
  /** `mark` is that of what is on the screen. */
  readonly say: (replyId: string, meaning: MeaningWord, mark: string) => void;
}

/**
 * Says what an answer means, and follows what the removal tool has to do for it. What somebody said is noted
 * before that, so the page shows it at once. From then on the next choice is sent too, whatever is still at work:
 * the server has both done in turn.
 */
export function useMeaning(
  person: PersonLine,
  /** Everything about the request and the answer is asked for anew. With what there is to say. */
  onChanged: (says?: string) => void,
): SaysMeaning {
  const server = useServer();
  const follow = useFollow(person.id);
  /** One is on its way to the server. What comes back from it says what the next one is about. */
  const isSaying = useRef(false);
  const newest = useRef(0);
  const [pressed, setPressed] = useState<Pressed>();
  const say = (replyId: string, meaning: MeaningWord, mark: string) => {
    if (isSaying.current) {
      setPressed((first) =>
        first === undefined || (first.replyId === replyId && first.meaning === meaning)
          ? first
          : { ...first, isOtherTooEarly: true },
      );
      return;
    }
    isSaying.current = true;
    newest.current += 1;
    const turn = newest.current;
    setPressed({ replyId, meaning, step: 'saying' });
    const now = (step: Pressed['step'], end?: NotAll) => {
      setPressed((before) => ({
        ...{ replyId, meaning, step },
        ...(end === undefined ? {} : { end }),
        ...(before?.isOtherTooEarly === true ? { isOtherTooEarly: true } : {}),
      }));
    };
    const send = async () => {
      const sent = await server.send(ROUTES.sayWhatReplyMeans, {
        params: { personId: person.id, replyId },
        body: { meaning, seen: mark },
      });
      isSaying.current = false;
      if (!sent.ok) {
        now('over', isLost(sent) ? { kind: 'lost' } : { kind: 'refused', no: sent });
        onChanged();
        return;
      }
      const { run: begun } = sent.answer;
      now(begun === undefined ? 'over' : 'at-work');
      onChanged(texts.noted);
      if (begun === undefined) return;
      const run = await follow(begun);
      // Somebody has said something else since. Then the page tells how that one went.
      if (turn !== newest.current) {
        onChanged();
        return;
      }
      const isDone = run?.state === 'done' && run.needs === undefined;
      now('over', isDone ? undefined : { kind: 'not-done', run });
      onChanged(texts.noted);
    };
    void send();
  };
  return { pressed, say };
}
