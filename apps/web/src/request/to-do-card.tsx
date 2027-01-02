import type { ReactElement, ReactNode } from 'react';
import {
  whatReplyNeeds,
  type PersonLine,
  type ReplyLine,
  type RequestAnswer,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import { ByHandSteps } from '../letters/by-hand-steps.js';
import { didNotWorkText } from '../letters/letters.js';
import { useIsOwn } from '../navigation/account.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { MarkRead, canMarkRead } from '../replies/mark-read.js';
import type { Again } from '../server/use-server.js';
import { Button, Card, Section, SmallText } from '../ui/index.js';
import { Complaint } from './complaint.js';
import { FormCard } from './form-card.js';
import { texts } from './texts.js';

/** What the request asks somebody to do, and the way there. */
export function ToDoCard(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** The reply whose words stand above, which the card is about. */
  readonly reply: ReplyLine | undefined;
  /** Where somebody can read it. Undefined while nobody knows yet. */
  readonly readIn: 'app' | 'mailbox' | undefined;
  /** Opens the form for an answer that Unlisted did not find. Undefined while it is open. */
  readonly onAnswer: (() => void) | undefined;
  /** Asks for the request once more. */
  readonly again: Again;
  /** Something about the request is different now. */
  readonly onChanged: (says?: string) => void;
}): ReactElement | null {
  const { person, request, reply, readIn, onAnswer, again, onChanged } = props;
  const isOwn = useIsOwn(person.id);
  const mailbox = isOwn ? texts.yourMailbox : texts.theMailbox;
  const { toDo, waiting } = request;
  const card = (title: string, text: string, more: ReactNode) => (
    <Card look="soft" title={title}>
      <p>{text}</p>
      {more}
    </Card>
  );
  /** A letter that says that they did not answer is wrong if they did. */
  const didAnswer = onAnswer && (
    <div>
      <Button look="link" onClick={onAnswer}>
        {texts.didAnswer}
      </Button>
    </div>
  );
  const complaint = (
    <Complaint person={person} request={request} onChanged={onChanged}>
      {didAnswer}
    </Complaint>
  );
  if (toDo === undefined) {
    return request.complaintPutAway === true && person.mayDo !== 'view' ? (
      complaint
    ) : (
      <WhatTheySay request={request} mailbox={mailbox} />
    );
  }
  if (person.mayDo === 'view') return null;
  if (toDo === 'complain') return complaint;
  const wantsLink = whatReplyNeeds(reply?.kind ?? '') === 'link';
  const send = (label: string, page: (id: string) => string) =>
    isOwner(person) ? (
      <LeadsTo personId={person.id} page={page} label={label} />
    ) : (
      <SmallText>{texts.onlyOwnerSends(person.displayName)}</SmallText>
    );
  switch (toDo) {
    case 'check-letter': {
      const [letter] = waiting;
      if (letter?.followUp === 'answer-wants_id') {
        const isAgain = letter.wentAlready !== undefined;
        const text =
          didNotWorkText(letter)?.text(letter.company) ??
          (isAgain ? `${texts.identityAnswer} ${wentAlreadyText(letter)}` : texts.identityAnswer);
        return card(texts.identityTitle, text, send(texts.checkIt, pageOf.letters));
      }
      return card(
        letter?.goesAgain === undefined
          ? texts.letterReady[letter?.kind ?? 'other']
          : texts.againReady,
        (letter && didNotWorkText(letter)?.text(letter.company)) ??
          (letter?.goesAgain !== undefined
            ? (letter.goesAgain.countedAsSent === true ? texts.goesAgainCounted : texts.goesAgain)(
                letter.to,
              )
            : letter?.wentAlready === undefined
              ? texts.letterText
              : wentAlreadyText(letter)),
        <>
          {send(texts.checkIt, pageOf.letters)}
          {letter?.kind === 'reminder' || letter?.kind === 'final-notice' ? didAnswer : null}
        </>,
      );
    }
    case 'details':
      return card(texts.detailsTitle, texts.detailsText, send(texts.checkIt, pageOf.letters));
    case 'send-by-hand': {
      const letter = waiting.find(({ byHandOnly }) => byHandOnly) ?? waiting[0];
      if (letter === undefined) return card(texts.byHandTitle, texts.byHandText, null);
      return (
        <Section title={texts.byHandTitle}>
          <ByHandSteps
            key={letter.fingerprint}
            personId={person.id}
            letter={letter}
            isAnswerHere
            onSent={() => {
              onChanged(texts.byHandNoted(letter.company));
            }}
            onChanged={() => {
              onChanged();
            }}
          />
        </Section>
      );
    }
    case 'fill-in-form':
      return <FormCard person={person} request={request} again={again} onChanged={onChanged} />;
    case 'read-reply':
      if (reply?.text === 'for-owner-only') {
        return card(texts.othersReadTitle, texts.othersReadText(person.displayName), null);
      }
      return card(
        wantsLink ? texts.linkTitle : texts.readTitle,
        wantsLink ? texts.linkText(mailbox) : texts.readText(mailbox),
        reply === undefined || readIn === undefined || !canMarkRead(person, reply) ? null : (
          <MarkRead personId={person.id} replies={[reply.id]} readIn={readIn} onRead={onChanged} />
        ),
      );
    case 'answer-missing':
      return card(
        texts.answerTitle,
        reply?.text === 'for-owner-only'
          ? texts.othersReadText(person.displayName)
          : texts.answerText(mailbox),
        null,
      );
    case 'reply-damaged':
      // The timeline says it, also to somebody who may only look.
      return null;
    case 'identity':
      return card(texts.identityTitle, texts.identityText, null);
    case 'look':
      return card(texts.lookTitle, texts.lookText, null);
  }
}

/** What an answer comes to where nothing is to do. It is their word, and the app has nothing to check it with. */
function WhatTheySay(props: {
  readonly request: RequestAnswer;
  readonly mailbox: string;
}): ReactElement | null {
  const { request, mailbox } = props;
  const { state } = request.expert;
  const [title, text] =
    state === 'done'
      ? [texts.settledTitle, texts.settledText]
      : state === 'no_record'
        ? [texts.nothingTitle, texts.nothingText(mailbox)]
        : state === 'bounced'
          ? [texts.bouncedTitle, texts.bouncedText]
          : [];
  if (title === undefined) return null;
  return (
    <Card look="soft" title={title}>
      <p>{text}</p>
    </Card>
  );
}

const wentAlreadyText = ({ wentAlready }: Pick<WaitingLetterAnswer, 'wentAlready'>): string =>
  wentAlready?.countedAsSent === true ? texts.countedAlready : texts.wentAlready;
