import type { ReactElement } from 'react';
import type { PersonLine, RequestAnswer } from '@unlisted/core';
import { OldDetailsNote, OldSubject } from '../letters/old-details.js';
import { useIsOwn } from '../navigation/account.js';
import { isOwner } from '../navigation/people.js';
import { longDay } from '../time/dates.js';
import { Note } from '../ui/index.js';
import { texts } from './texts.js';

interface About {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
}

/** That a letter which waits has old details. Where its steps are on the page, they say so already. */
export function OldLetter({ person, request }: About): ReactElement | null {
  const isOwn = useIsOwn(person.id);
  if (request.toDo === 'send-by-hand' && person.mayDo !== 'view') return null;
  const old = request.waiting.filter(({ oldDetails }) => oldDetails !== undefined);
  const letter = old.find(({ oldDetails }) => oldDetails?.isCertain === true) ?? old[0];
  return (
    <>
      <OldDetailsNote
        oldDetails={letter?.oldDetails}
        isOwn={isOwn}
        advice={isOwner(person) && letter?.goesAgain === undefined ? 'set-aside-there' : undefined}
      />
      <OldSubject
        letter={request.waiting.find(({ subjectHasOldName }) => subjectHasOldName === true)}
        isOwn={isOwn}
      />
    </>
  );
}

/** That a letter did not go because the person lives somewhere else now. */
export function SetAsideByMove({ person, request }: About): ReactElement | null {
  const isOwn = useIsOwn(person.id);
  const { company, setAsideByMove } = request;
  if (setAsideByMove === undefined) return null;
  const { at, kind } = setAsideByMove;
  return (
    <Note title={texts.setAsideByMove[kind]}>
      <p>{texts.setAsideByMoveText(company, longDay(at), isOwn)}</p>
    </Note>
  );
}
