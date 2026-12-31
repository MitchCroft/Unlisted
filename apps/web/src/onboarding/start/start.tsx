import { useContext, useId, useState, type ReactElement } from 'react';
import { ROUTES, type PersonAnswer } from '@unlisted/core';
import { minutesOf } from '../../auth/refusal.js';
import { pageOf } from '../../navigation/people.js';
import { useSaving, useServer } from '../../server/use-server.js';
import {
  AppLink,
  Button,
  Buttons,
  LinkList,
  Note,
  OpenPage,
  Outcome,
  Problem,
  StepPart,
} from '../../ui/index.js';
import { texts } from './texts.js';

export interface Missing {
  /** Of the part that it is in. */
  readonly part: string;
  readonly label: string;
}

interface No {
  readonly title: string;
  readonly text: string;
}

/** The end of the set-up: the button that has the first letters written, and why it is off as long as something is missing. */
export function Start(props: {
  readonly id: string;
  readonly number: number;
  readonly person: PersonAnswer | undefined;
  readonly missing: readonly Missing[];
  readonly byHand: boolean;
  readonly onFinished: (person: PersonAnswer) => void;
}): ReactElement {
  const { id, number, person, missing, byHand, onFinished } = props;
  const server = useServer();
  const openPage = useContext(OpenPage);
  const { saving, failure, save } = useSaving();
  const [no, setNo] = useState<No>();
  const [isUnknown, setIsUnknown] = useState(false);
  const reason = useId();
  const hasLetters = person?.hasLetters !== false;
  const isFinished = person?.setUp === 'none';
  const isReady = missing.length === 0;

  const finish = () => {
    setNo(undefined);
    if (person === undefined) return;
    const params = { personId: person.id };
    const goOn = (now: PersonAnswer) => {
      onFinished(now);
      openPage?.(pageOf.overview(now.id));
    };
    save(async () => {
      setIsUnknown(false);
      const sent = await server.send(ROUTES.finishSetUp, {
        params,
        body: { byHand },
      });
      if (sent.ok) {
        goOn(sent.answer);
        return undefined;
      }
      const { error } = sent;
      if (error === undefined) {
        // Only the answer may have got lost, so the server says what is so.
        const now = await server.send(ROUTES.person, { params });
        if (now.ok && now.answer.setUp === 'none') {
          goOn(now.answer);
          return undefined;
        }
        setIsUnknown(!now.ok);
        return sent.failure;
      }
      if (error.reason === 'no-consent') {
        setNo({ title: texts.notStarted, text: texts.noConsent });
      } else if (error.reason === 'set-up-not-finished') {
        setNo({ title: texts.notStarted, text: texts.notFinished });
      } else if (error.reason === 'wait' || error.statusCode === 429) {
        const seconds = error.reason === 'wait' ? error.details.seconds : undefined;
        setNo({ title: texts.tooMany, text: texts.wait(minutesOf(seconds)) });
      } else {
        return sent.failure;
      }
      return undefined;
    });
  };

  return (
    <StepPart id={id} number={number} title={texts.title}>
      {isFinished ? (
        <>
          <p>{texts.finished}</p>
          <AppLink href={pageOf.overview(person.id)}>{texts.toOverview}</AppLink>
        </>
      ) : (
        <>
          <p>{hasLetters ? texts.what : texts.noLetters}</p>
          {hasLetters && !byHand ? <p>{texts.notYet}</p> : null}
          {/* Both places are always there: what comes into the first is read out, and the keys can be in the second. */}
          <Outcome>{isReady ? <p>{texts.ready}</p> : null}</Outcome>
          <div id={reason} tabIndex={-1}>
            {isReady ? null : (
              <Note
                kind="warning"
                isQuiet
                title={hasLetters ? texts.missing : texts.missingNoLetters}
              >
                <LinkList
                  long
                  links={missing.map(({ part, label }) => ({ href: `#${part}`, label }))}
                />
              </Note>
            )}
          </div>
          <Buttons>
            <Button
              look="main"
              size="big"
              offBecause={isReady ? undefined : reason}
              onClick={finish}
            >
              {saving ? texts.working : hasLetters ? texts.write : texts.finish}
            </Button>
          </Buttons>
          {no === undefined ? null : (
            <Note kind="error" title={no.title}>
              {no.text}
            </Note>
          )}
          {failure === undefined ? null : (
            <Problem failure={failure} title={isUnknown ? texts.notKnown : texts.notStarted} />
          )}
        </>
      )}
    </StepPart>
  );
}
