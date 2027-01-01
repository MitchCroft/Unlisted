import type { ReactElement, ReactNode } from 'react';
import {
  whatReplyNeeds,
  type PersonLine,
  type ReplyLine,
  type RequestAnswer,
} from '@unlisted/core';
import { ByHandSteps } from '../letters/by-hand-steps.js';
import { didNotWorkText } from '../letters/letters.js';
import { useIsOwn } from '../navigation/account.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { MarkRead, canMarkRead } from '../replies/mark-read.js';
import { Card, Facts, Section, SmallText } from '../ui/index.js';
import { hasText } from './events.js';
import { texts } from './texts.js';

/**
 * What the request asks somebody to do, and the way there. The second part of #186 puts the steps for a form
 * and what a reply means in here. Until they and those for a complaint are there, the card says so.
 */
export function ToDoCard(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** The reply whose words stand above, which the card is about. */
  readonly reply: ReplyLine | undefined;
  /** Something about the request is different now. */
  readonly onChanged: (says?: string) => void;
}): ReactElement | null {
  const { person, request, reply, onChanged } = props;
  const isOwn = useIsOwn(person.id);
  const mailbox = isOwn ? texts.yourMailbox : texts.theMailbox;
  const { toDo, waiting, form } = request;
  const card = (title: string, text: string, more: ReactNode) => (
    <Card look="soft" title={title}>
      <p>{text}</p>
      {more}
    </Card>
  );
  if (toDo === undefined) return <WhatTheySay request={request} mailbox={mailbox} />;
  if (person.mayDo === 'view') return null;
  const wantsLink = whatReplyNeeds(reply?.kind ?? '') === 'link';
  const notHere = <SmallText>{texts.notHere}</SmallText>;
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
        const text = didNotWorkText(letter)?.text(letter.company) ?? texts.identityAnswer;
        return card(texts.identityTitle, text, send(texts.checkIt, pageOf.letters));
      }
      return card(
        texts.letterReady[letter?.kind ?? 'other'],
        (letter && didNotWorkText(letter)?.text(letter.company)) ??
          (letter?.wentAlready === undefined ? texts.letterText : texts.wentAlready),
        send(texts.checkIt, pageOf.letters),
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
      return card(
        texts.formTitle,
        texts.formText,
        <>
          {form === undefined ? null : (
            <Facts
              facts={[
                // Only the words: a company chose the address, and nothing has looked at it.
                { name: texts.formPage, value: form.page },
                { name: texts.formAsks, value: form.asksFor },
              ].filter(({ value }) => value !== undefined && value !== '')}
            />
          )}
          {notHere}
        </>,
      );
    case 'read-reply':
      return card(
        wantsLink ? texts.linkTitle : texts.readTitle,
        wantsLink ? texts.linkText(mailbox) : texts.readText(mailbox),
        <>
          {reply === undefined || !canMarkRead(person, reply) ? null : (
            <MarkRead
              personId={person.id}
              replies={[reply.id]}
              readIn={hasText(reply) ? 'app' : 'mailbox'}
              onRead={onChanged}
            />
          )}
          <SmallText>{texts.readLater}</SmallText>
        </>,
      );
    case 'answer-missing':
      return card(texts.answerTitle, texts.answerText(mailbox), null);
    case 'reply-damaged':
      // The timeline says it, also to somebody who may only look.
      return null;
    case 'identity':
      return card(texts.identityTitle, texts.identityText, null);
    case 'complain':
      return card(texts.complainTitle, texts.complainText, notHere);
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
