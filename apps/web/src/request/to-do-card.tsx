import type { ReactElement, ReactNode } from 'react';
import type { PersonLine, RequestAnswer } from '@unlisted/core';
import { isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/planned.js';
import { Card, Facts, SmallText } from '../ui/index.js';
import { texts } from './texts.js';

/**
 * What the request asks somebody to do, and the way there. #186 puts the steps for a form, a reply, an
 * identity document and a complaint in here. Until then the card says that they are missing.
 */
export function ToDoCard(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
}): ReactElement | null {
  const { person, request } = props;
  const { toDo, waiting, form } = request;
  if (toDo === undefined || person.mayDo === 'view') return null;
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
        letter?.wentAlready === undefined ? texts.letterText : texts.wentAlready,
        send(texts.checkIt, pageOf.letters),
      );
    }
    case 'details':
      return card(texts.detailsTitle, texts.detailsText, send(texts.checkIt, pageOf.letters));
    case 'send-by-hand':
      return card(texts.byHandTitle, texts.byHandText, send(texts.byHand, pageOf.lettersByHand));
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
    case 'identity':
      return card(texts.identityTitle, texts.identityText, notHere);
    case 'complain':
      return card(texts.complainTitle, texts.complainText, notHere);
    case 'look':
      return card(texts.lookTitle, texts.lookText, null);
  }
}
