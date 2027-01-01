import type { ReactElement, ReactNode } from 'react';
import type { PersonLine, RequestAnswer } from '@unlisted/core';
import { ByHandSteps } from '../letters/by-hand-steps.js';
import { didNotWorkText } from '../letters/letters.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { Card, Facts, Section, SmallText } from '../ui/index.js';
import { Complaint } from './complaint.js';
import { texts } from './texts.js';

/**
 * What the request asks somebody to do, and the way there. #186 puts the steps for a form, a reply and
 * an identity document in here. Until then the card says that they are missing.
 */
export function ToDoCard(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** Something about the request is different now. */
  readonly onChanged: (says?: string) => void;
}): ReactElement | null {
  const { person, request, onChanged } = props;
  const { toDo, waiting, form } = request;
  const isPutAway = request.complaintPutAway === true;
  if ((toDo === undefined && !isPutAway) || person.mayDo === 'view') return null;
  if (toDo === undefined || toDo === 'complain') {
    return <Complaint person={person} request={request} onChanged={onChanged} />;
  }
  const card = (title: string, text: string, more: ReactNode) => (
    <Card look="soft" title={title}>
      <p>{text}</p>
      {more}
    </Card>
  );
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
      return card(texts.readTitle, texts.readText, notHere);
    case 'answer-missing':
      return card(texts.answerTitle, texts.answerText, notHere);
    case 'reply-damaged':
      // The timeline says it, also to somebody who may only look.
      return null;
    case 'identity':
      return card(texts.identityTitle, texts.identityText, notHere);
    case 'look':
      return card(texts.lookTitle, texts.lookText, null);
  }
}
