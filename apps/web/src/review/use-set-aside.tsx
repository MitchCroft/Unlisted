import { useState, type ReactNode } from 'react';
import { ROUTES, type RefusedLetter } from '@unlisted/core';
import { asShown, partOf } from '../letters/letters.js';
import { Refused, type No } from '../letters/refused.js';
import { useFollow } from '../server/use-follow.js';
import { useSaving, useServer } from '../server/use-server.js';
import { Note, Question } from '../ui/index.js';
import { texts } from './texts.js';

type Result =
  | { readonly is: 'done' }
  | { readonly is: 'refused'; readonly no: No }
  | { readonly is: 'not-done'; readonly text: string };

export interface SetAside {
  readonly saving: boolean;
  /** Asks first, with what it means for each of them. */
  readonly ask: (letters: readonly RefusedLetter[]) => void;
  /** Always in the page, beside the button. */
  readonly question: ReactNode;
  /** Those that the last press was about, and what came of it. */
  readonly last:
    { readonly letters: readonly RefusedLetter[]; readonly result: Result } | undefined;
}

/** Sets letters aside at once, and not only with the next send. */
export function useSetAside(
  personId: string,
  /** Something is different now. With the letters once all of them are set aside. */
  onChanged: (done?: readonly RefusedLetter[]) => Promise<unknown>,
): SetAside {
  const server = useServer();
  const follow = useFollow(personId);
  const { saving, save } = useSaving();
  const [asks, setAsks] = useState<readonly RefusedLetter[]>();
  const [last, setLast] = useState<SetAside['last']>();

  const setAside = (letters: readonly RefusedLetter[]) => {
    save(async () => {
      setLast(undefined);
      const sent = await server.send(ROUTES.setAsideLetters, {
        params: { personId },
        body: { letters: letters.map(asShown) },
      });
      setAsks(undefined);
      if (!sent.ok) {
        setLast({ letters, result: { is: 'refused', no: sent } });
        await onChanged();
        return undefined;
      }
      // Until it is done, nothing can go, and the page has to say so.
      void onChanged();
      const run = await follow(sent.answer);
      const stayed = run?.needs?.reason === 'letters-stayed' ? run.needs.letters : [];
      if (run?.state === 'done' && run.needs === undefined) {
        setLast({ letters, result: { is: 'done' } });
        await onChanged(letters);
        return undefined;
      }
      const names = stayed.map(({ company }) => company).join(', ');
      const text = stayed.length > 0 ? texts.asideStayed(names) : texts.tryLater;
      setLast({ letters, result: { is: 'not-done', text } });
      await onChanged();
      return undefined;
    });
  };

  return {
    saving,
    ask: setAsks,
    last,
    question:
      asks === undefined ? null : (
        <Question
          title={texts.asideAllTitle(asks.length)}
          yes={texts.asideAllYes(asks.length)}
          busy={saving}
          onYes={() => {
            setAside(asks);
          }}
          onClose={() => {
            setAsks(undefined);
          }}
        >
          {asks.map((letter) => (
            <p key={partOf(letter)}>{texts.asideMeans[letter.kind](letter.company)}</p>
          ))}
          <p>{texts.asideAllText}</p>
        </Question>
      ),
  };
}

/** Why they were not set aside. Nothing when they were. */
export function NotSetAside(props: {
  readonly last: SetAside['last'];
  readonly title: string;
}): ReactNode {
  const { last, title } = props;
  if (last === undefined || last.result.is === 'done') return null;
  if (last.result.is === 'refused') return <Refused no={last.result.no} title={title} />;
  return (
    <Note kind="error" title={title}>
      <p>{last.result.text}</p>
    </Note>
  );
}
