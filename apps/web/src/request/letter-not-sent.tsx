import type { ReactElement } from 'react';
import type { PersonLine, RequestAnswer } from '@unlisted/core';
import { Buttons, Details, MailLink, Note, ToCopy } from '../ui/index.js';
import { texts } from './texts.js';

/** They say that it is settled, or nothing more is to come. The timeline still has it then. */
const IS_OVER: ReadonlySet<string> = new Set(['they_say_resolved', 'closed']);

/** That a letter did not go although the removal tool counts it as sent, and the letter to copy. */
export function LetterNotSent(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
}): ReactElement | null {
  const { company, notSent, status } = props.request;
  if (notSent === undefined || (status.kind === 'mapped' && IS_OVER.has(status.bucket))) {
    return null;
  }
  const { letter } = notSent;
  const maySend = props.person.mayDo !== 'view';
  return (
    <Note kind="warning" title={texts.notSentTitle}>
      <p>{texts.notSentText(company)}</p>
      {letter === undefined ? (
        <p>{texts.notSentGone}</p>
      ) : maySend ? (
        <>
          <p>{texts.notSentCopy}</p>
          <Buttons>
            <MailLink to={letter.to} subject={letter.subject} text={letter.text}>
              {texts.openMail}
            </MailLink>
          </Buttons>
          <Details summary={texts.copyLetter}>
            <ToCopy
              pieces={[
                { name: texts.address, text: letter.to },
                { name: texts.subject, text: letter.subject },
                { name: texts.letter, text: letter.text, long: true },
              ]}
            />
          </Details>
        </>
      ) : null}
    </Note>
  );
}
