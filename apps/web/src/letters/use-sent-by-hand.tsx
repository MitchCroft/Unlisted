import { useState, type ReactNode } from 'react';
import { ROUTES, type WaitingLetterAnswer } from '@unlisted/core';
import { useFollow } from '../server/use-follow.js';
import { useSaving, useServer } from '../server/use-server.js';
import { Note } from '../ui/index.js';
import { asShown } from './letters.js';
import { Refused, type No } from './refused.js';
import { texts } from './texts.js';

type Problem =
  | { readonly kind: 'refused'; readonly no: No }
  | { readonly kind: 'not-noted'; readonly says: string };

export interface SentByHand {
  readonly saving: boolean;
  readonly iSentIt: (letter: WaitingLetterAnswer) => void;
  /** Why the last press did not note it, and for which letter. */
  readonly problem: { readonly letter: WaitingLetterAnswer; readonly says: ReactNode } | undefined;
}

/** "I sent it", for one letter at a time. */
export function useSentByHand(parts: {
  readonly personId: string;
  /** The server is at work on it. */
  readonly onBegun?: () => void;
  /** The server has noted that it went. */
  readonly onSent: (letter: WaitingLetterAnswer) => Promise<void> | void;
  /** The letter is another one by now, or not there any more, or still waits because that did not work. */
  readonly onChanged: () => Promise<void> | void;
}): SentByHand {
  const { personId, onBegun, onSent, onChanged } = parts;
  const server = useServer();
  const follow = useFollow(personId);
  const { saving, save } = useSaving();
  const [last, setLast] = useState<{
    readonly letter: WaitingLetterAnswer;
    readonly problem: Problem;
  }>();

  const iSentIt = (letter: WaitingLetterAnswer) => {
    save(async () => {
      setLast(undefined);
      const body = asShown(letter);
      const sent = await server.send(ROUTES.markLetterSent, { params: { personId }, body });
      if (!sent.ok) {
        setLast({
          letter,
          problem:
            sent.error === undefined
              ? { kind: 'not-noted', says: texts.notKnownNoted }
              : { kind: 'refused', no: sent },
        });
        if (sent.error?.reason === 'letters-changed') await onChanged();
        return undefined;
      }
      onBegun?.();
      const run = await follow(sent.answer);
      if (run?.state === 'done' && run.needs === undefined) {
        await onSent(letter);
        return undefined;
      }
      const hasChanged = run?.needs?.reason === 'letters-stayed';
      const says = hasChanged ? texts.notNotedChanged : texts.notNotedOther;
      setLast({ letter, problem: { kind: 'not-noted', says } });
      await onChanged();
      return undefined;
    });
  };

  return {
    saving,
    iSentIt,
    problem: last && {
      letter: last.letter,
      says:
        last.problem.kind === 'refused' ? (
          <Refused no={last.problem.no} title={texts.notNoted} />
        ) : (
          <Note kind="error" title={texts.notNoted}>
            <p>{last.problem.says}</p>
          </Note>
        ),
    },
  };
}
