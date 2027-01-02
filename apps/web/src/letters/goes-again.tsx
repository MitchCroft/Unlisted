import type { ReactElement } from 'react';
import type { WaitingLetterAnswer } from '@unlisted/core';
import { longDay } from '../time/dates.js';
import { Note } from '../ui/index.js';
import { texts } from './texts.js';

/** Beside a letter to a company that got the request before, at another address. */
export function GoesAgain(props: {
  readonly letter: Pick<WaitingLetterAnswer, 'byHandOnly' | 'company' | 'goesAgain' | 'to'>;
}): ReactElement | null {
  const { byHandOnly, company, goesAgain, to } = props.letter;
  if (goesAgain === undefined) return null;
  return (
    <Note kind="warning" title={texts.goesAgainTitle}>
      <p>
        {(goesAgain.countedAsSent === true ? texts.goesAgainCounted : texts.goesAgain)(
          company,
          longDay(goesAgain.at),
          to,
        )}
      </p>
      {byHandOnly ? null : <p>{texts.goesAgainAlways}</p>}
    </Note>
  );
}
