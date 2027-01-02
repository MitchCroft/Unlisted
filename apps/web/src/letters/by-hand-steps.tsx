import type { ReactElement } from 'react';
import type { WaitingLetterAnswer } from '@unlisted/core';
import { useIsOwn } from '../navigation/account.js';
import { longDay } from '../time/dates.js';
import { Button, MailLink, Note, Steps, ToCopy } from '../ui/index.js';
import { DidAnswer } from './did-answer.js';
import { GoesAgain } from './goes-again.js';
import { OldDetailsNote } from './old-details.js';
import { didNotWorkText } from './letters.js';
import { texts } from './texts.js';
import { useSentByHand } from './use-sent-by-hand.js';

/**
 * How somebody sends a letter from their own mail. The app sends nothing here, and never says that it went
 * before the person does.
 */
export function ByHandSteps(props: {
  readonly personId: string;
  readonly letter: WaitingLetterAnswer;
  /** The page shows what the company answered, if its meaning was not clear. */
  readonly isAnswerHere?: boolean;
  /** The server has noted that it went. */
  readonly onSent: () => void;
  /** The letter is another one by now, or not there any more, or still waits because that did not work. */
  readonly onChanged: () => void;
}): ReactElement {
  const { personId, letter, isAnswerHere = false, onSent, onChanged } = props;
  const { iSentIt, problem, saving } = useSentByHand({ personId, onSent, onChanged });
  const { byHandOnly, goesAgain, subject, text, to, wentAlready } = letter;
  const undone = didNotWorkText(letter);
  const isOwn = useIsOwn(personId);

  return (
    <>
      {undone === undefined || problem !== undefined ? null : (
        <Note kind="warning" title={undone.title}>
          <p>
            {undone.text(letter.company)}
            {letter.didNotWork === 'set-aside' && goesAgain === undefined
              ? ` ${texts.doNotSend}`
              : null}
          </p>
        </Note>
      )}
      <DidAnswer personId={personId} letter={letter} isAnswerHere={isAnswerHere} />
      <GoesAgain letter={letter} />
      <OldDetailsNote oldDetails={letter.oldDetails} isOwn={isOwn} advice="by-hand" />
      <Steps
        steps={[
          ...(byHandOnly ? [{ title: texts.look, children: <p>{texts.lookText}</p> }] : []),
          {
            title: texts.sendIt,
            children: (
              <>
                {wentAlready === undefined || goesAgain !== undefined ? null : (
                  <p>
                    <b>
                      {wentAlready.at === undefined
                        ? texts.wentBeforeNoDay
                        : texts.wentBefore(longDay(wentAlready.at))}
                    </b>
                  </p>
                )}
                <MailLink to={to} subject={subject} text={text}>
                  {texts.open}
                </MailLink>
                <p>{texts.orCopy}</p>
                <ToCopy
                  pieces={[
                    { name: texts.address, text: to },
                    { name: texts.subject, text: subject },
                    { name: texts.letter, text, long: true },
                  ]}
                />
              </>
            ),
          },
          {
            title: texts.sayIt,
            children: (
              <>
                <p>{texts.sayItText}</p>
                <Button
                  look="main"
                  onClick={() => {
                    iSentIt(letter);
                  }}
                >
                  {saving ? texts.noting : texts.iSentIt}
                </Button>
                {problem?.says}
              </>
            ),
          },
        ]}
      />
    </>
  );
}
