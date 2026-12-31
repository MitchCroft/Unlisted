import { useState, type ReactElement } from 'react';
import { ROUTES, type WaitingLetterAnswer } from '@unlisted/core';
import { useFollow } from '../server/use-follow.js';
import { useSaving, useServer } from '../server/use-server.js';
import { longDay } from '../time/dates.js';
import { Button, MailLink, Note, Steps, ToCopy } from '../ui/index.js';
import { asShown } from './letters.js';
import { Refused, type No } from './refused.js';
import { texts } from './texts.js';

type Outcome =
  | { readonly kind: 'refused'; readonly no: No }
  | { readonly kind: 'not-noted'; readonly says: string };

/**
 * How somebody sends a letter from their own mail. The app sends nothing here, and never says that it went
 * before the person does.
 */
export function ByHandSteps(props: {
  readonly personId: string;
  readonly letter: WaitingLetterAnswer;
  /** The server has noted that it went. */
  readonly onSent: () => void;
  /** The letter is another one by now, or not there any more. */
  readonly onChanged: () => void;
}): ReactElement {
  const { personId, letter, onSent, onChanged } = props;
  const server = useServer();
  const follow = useFollow(personId);
  const { saving, save } = useSaving();
  const [outcome, setOutcome] = useState<Outcome>();
  const { byHandOnly, subject, text, to, wentAlready } = letter;

  const iSentIt = () => {
    save(async () => {
      setOutcome(undefined);
      const body = asShown(letter);
      const sent = await server.send(ROUTES.markLetterSent, { params: { personId }, body });
      if (!sent.ok) {
        setOutcome(
          sent.error === undefined
            ? { kind: 'not-noted', says: texts.notKnownNoted }
            : { kind: 'refused', no: sent },
        );
        if (sent.error?.reason === 'letters-changed') onChanged();
        return undefined;
      }
      const run = await follow(sent.answer);
      if (run?.state === 'done' && run.needs === undefined) {
        onSent();
        return undefined;
      }
      const hasChanged = run?.needs?.reason === 'letters-stayed';
      setOutcome({
        kind: 'not-noted',
        says: hasChanged ? texts.notNotedChanged : texts.notNotedOther,
      });
      if (hasChanged || run === undefined) onChanged();
      return undefined;
    });
  };

  return (
    <Steps
      steps={[
        ...(byHandOnly ? [{ title: texts.look, children: <p>{texts.lookText}</p> }] : []),
        {
          title: texts.sendIt,
          children: (
            <>
              {wentAlready === undefined ? null : (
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
              <Button look="main" onClick={iSentIt}>
                {saving ? texts.noting : texts.iSentIt}
              </Button>
              {outcome === undefined ? null : outcome.kind === 'refused' ? (
                <Refused no={outcome.no} title={texts.notNoted} />
              ) : (
                <Note kind="error" title={texts.notNoted}>
                  <p>{outcome.says}</p>
                </Note>
              )}
            </>
          ),
        },
      ]}
    />
  );
}
