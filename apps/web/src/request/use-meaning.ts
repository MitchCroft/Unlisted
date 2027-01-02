import { useState } from 'react';
import { ROUTES, type MeaningWord, type PersonLine, type RunAnswer } from '@unlisted/core';
import type { No } from '../letters/refused.js';
import { isLost } from '../replies/look.js';
import { useFollow } from '../server/use-follow.js';
import { useSaving, useServer } from '../server/use-server.js';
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
}

export interface SaysMeaning {
  readonly pressed: Pressed | undefined;
  /** `mark` is that of what is on the screen. */
  readonly say: (replyId: string, meaning: MeaningWord, mark: string) => void;
}

/**
 * Says what an answer means, and follows what the removal tool has to do for it. What somebody said is noted
 * before that, so the page shows it at once.
 */
export function useMeaning(
  person: PersonLine,
  /** Everything about the request and the answer is asked for anew. With what there is to say. */
  onChanged: (says?: string) => void,
): SaysMeaning {
  const server = useServer();
  const follow = useFollow(person.id);
  const { save } = useSaving();
  const [pressed, setPressed] = useState<Pressed>();
  const say = (replyId: string, meaning: MeaningWord, mark: string) => {
    save(async () => {
      const about = { replyId, meaning };
      const over = (end?: NotAll) => {
        setPressed({ ...about, step: 'over', ...(end === undefined ? {} : { end }) });
      };
      setPressed({ ...about, step: 'saying' });
      const sent = await server.send(ROUTES.sayWhatReplyMeans, {
        params: { personId: person.id, replyId },
        body: { meaning, seen: mark },
      });
      if (!sent.ok) {
        over(isLost(sent) ? { kind: 'lost' } : { kind: 'refused', no: sent });
        onChanged();
        return undefined;
      }
      onChanged(texts.noted);
      if (sent.answer.run !== undefined) {
        setPressed({ ...about, step: 'at-work' });
        const run = await follow(sent.answer.run);
        const isDone = run?.state === 'done' && run.needs === undefined;
        over(isDone ? undefined : { kind: 'not-done', run });
        onChanged(texts.noted);
        return undefined;
      }
      over();
      return undefined;
    });
  };
  return { pressed, say };
}
