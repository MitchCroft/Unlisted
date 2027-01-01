import type { ReactElement, ReactNode } from 'react';
import { ROUTES, type PersonAnswer, type WaitingLetterAnswer } from '@unlisted/core';
import { MarkSwitch, WholeLetter } from '../letters/letter-sheet.js';
import { texts as letterTexts } from '../letters/texts.js';
import { useIsOwn } from '../navigation/account.js';
import { pageOf } from '../navigation/people.js';
import { ReplyWords } from '../request/reply.js';
import { useAnswer } from '../server/use-server.js';
import { longDay } from '../time/dates.js';
import {
  AppLink,
  Button,
  LetterTools,
  Note,
  PageTitle,
  TheirWords,
  TitleWithSteps,
} from '../ui/index.js';
import { kindTexts } from './plan.js';
import { texts } from './texts.js';

/** One letter to check, whole. Give it a `key` made of the letter. */
export function LetterPane(props: {
  readonly letter: WaitingLetterAnswer;
  readonly person: PersonAnswer;
  readonly at: number;
  readonly count: number;
  readonly onStep: (at: number) => void;
  readonly marks: boolean;
  readonly onMarks: (marks: boolean) => void;
  readonly isAside: boolean;
  /** It says something else than when it was set aside. */
  readonly isReworded: boolean;
  /** Left out for somebody who may not decide about it. */
  readonly onAside: (() => void) | undefined;
  /** `StillWaits`. */
  readonly children?: ReactNode;
}): ReactElement {
  const { letter, person, at, count, onStep, marks, onMarks, isAside, isReworded, onAside } = props;
  const { answeredUnclearly, company, kind, wentAlready } = letter;
  const isOwn = useIsOwn(person.id);
  return (
    <>
      <TitleWithSteps at={at} count={count} onStep={onStep}>
        <PageTitle>{letterTexts.letterTo(kindTexts(kind).one, company)}</PageTitle>
      </TitleWithSteps>
      <LetterTools>
        <MarkSwitch isOwn={isOwn} marks={marks} onMarks={onMarks} />
        {isAside ? <Note>{texts.asideMeans[kind](company)}</Note> : null}
        {onAside === undefined ? null : (
          <Button onClick={onAside}>{isAside ? texts.putBack : texts.setAside}</Button>
        )}
      </LetterTools>
      {isReworded ? (
        <Note kind="warning" title={texts.isRewordedTitle}>
          <p>{texts.isRewordedText}</p>
        </Note>
      ) : null}
      {props.children}
      {answeredUnclearly === undefined ? null : (
        <Note
          kind="warning"
          actions={
            <AppLink href={pageOf.open(person.id, letter.ref)} className="ui-button">
              {texts.readAnswer}
            </AppLink>
          }
        >
          {texts.didAnswer(longDay(answeredUnclearly.at))}
        </Note>
      )}
      {wentAlready === undefined ? null : (
        <Note kind="warning">
          {wentAlready.at === undefined
            ? letterTexts.wentBeforeNoDay
            : letterTexts.wentBefore(longDay(wentAlready.at))}
        </Note>
      )}
      {kind === 'answer' ? <WhatTheyWrote personId={person.id} request={letter.ref} /> : null}
      <WholeLetter
        letter={letter}
        from={person}
        isOwn={isOwn}
        marks={marks}
        told={person.details}
      />
    </>
  );
}

/** The newest reply to the request, which the answer is about. Without it, the answer is still there. */
function WhatTheyWrote(props: {
  readonly personId: string;
  readonly request: string;
}): ReactElement | null {
  const { personId, request } = props;
  const loaded = useAnswer(ROUTES.request, { params: { personId, ref: request } });
  if (loaded.state !== 'there') return null;
  const reply = loaded.answer.timeline.findLast((entry) => entry.kind === 'reply')?.reply;
  if (reply === undefined) return null;
  return (
    <TheirWords title={texts.theyWrote(longDay(reply.receivedAt))}>
      <ReplyWords personId={personId} reply={reply} onlyWords />
    </TheirWords>
  );
}
