import type { ReactElement } from 'react';
import type { WaitingLetterAnswer } from '@unlisted/core';
import { pageOf } from '../navigation/people.js';
import { longDay } from '../time/dates.js';
import { AppLink, Note } from '../ui/index.js';
import { texts } from './texts.js';

/** Beside a reminder whose text speaks of no answer, although the company sent one. */
export function DidAnswer(props: {
  readonly personId: string;
  readonly letter: Pick<WaitingLetterAnswer, 'answeredUnclearly' | 'ref'>;
  /** The page shows the answer itself, so nothing has to lead to it. */
  readonly isAnswerHere?: boolean;
}): ReactElement | null {
  const { personId, letter, isAnswerHere = false } = props;
  const { answeredUnclearly, ref } = letter;
  if (answeredUnclearly === undefined) return null;
  return (
    <Note
      kind="warning"
      {...(isAnswerHere
        ? {}
        : {
            actions: (
              <AppLink href={pageOf.open(personId, ref)} className="ui-button">
                {texts.readAnswer}
              </AppLink>
            ),
          })}
    >
      {texts.didAnswer(longDay(answeredUnclearly.at))}
    </Note>
  );
}
