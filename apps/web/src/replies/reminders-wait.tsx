import { useState, type ReactElement } from 'react';
import { ROUTES, type LettersToCheck, type PersonLine } from '@unlisted/core';
import { Refused, type No } from '../letters/refused.js';
import { isOwner } from '../navigation/people.js';
import { useCatchUp } from '../server/use-catch-up.js';
import { useLookAgain } from '../server/use-look-again.js';
import { useSaving, useServer, type Again } from '../server/use-server.js';
import { Button, Note, Outcome, SmallText } from '../ui/index.js';
import { KeepKeys } from './keep-keys.js';
import { isLost, useLook } from './look.js';
import { texts } from './texts.js';

/** Why reminders cannot go after a look that failed, and what can be done about it. For beside the letters. */
export function RemindersWait(props: {
  readonly person: PersonLine;
  readonly list: Pick<LettersToCheck, 'letters' | 'remindersWait' | 'failedLook'>;
  /** Asks for the letters once more. */
  readonly again: Again;
}): ReactElement {
  const { person, list, again } = props;
  const { failedLook, remindersWait } = list;
  const server = useServer();
  const { save } = useSaving();
  const [no, setNo] = useState<{ readonly no: No; readonly known: string | undefined }>();
  /** They have waited since this page was opened, so their end is news. */
  const [haveWaited, setHaveWaited] = useState(false);
  const has = list.letters.some(({ kind }) => kind === 'reminder' || kind === 'final-notice');
  const wait = has && remindersWait;
  if (wait && !haveWaited) setHaveWaited(true);
  const isOn = wait && failedLook === undefined;
  const couldNotAsk = useLookAgain(isOn, again);
  const { isBehind, catchUp } = useCatchUp(again);
  const known = isOn ? 'on' : wait ? failedLook : undefined;
  // Then the page shows what became of it.
  if (no !== undefined && isLost(no.no) && no.known !== known) setNo(undefined);
  const { button, refused } = useLook(person, known, () => {
    setNo(undefined);
    return catchUp();
  });

  const lookedMyself = (look: string) => {
    save(async () => {
      setNo(undefined);
      const params = { personId: person.id };
      const sent = await server.send(ROUTES.lookedMyself, { params, body: { look } });
      if (!sent.ok) setNo({ no: sent, known });
      // Also after a no: another look has begun or ended since, and then the page is older than that.
      await catchUp();
      return undefined;
    });
  };
  const isNoted = has && !wait && haveWaited && no === undefined;
  return (
    <KeepKeys>
      {isOn ? (
        <div role="status">
          <SmallText>{texts.lookIsOn}</SmallText>
          {couldNotAsk || isBehind ? <SmallText>{texts.notAgain}</SmallText> : null}
        </div>
      ) : wait && isBehind ? (
        <div role="status">
          <SmallText>{texts.notAskedWaits}</SmallText>
        </div>
      ) : wait ? (
        <Note
          kind="stopped"
          title={texts.waits}
          actions={
            person.mayDo === 'view' ? undefined : (
              <>
                {button('plain')}
                {isOwner(person) && failedLook !== undefined ? (
                  <Button
                    onClick={() => {
                      lookedMyself(failedLook);
                    }}
                  >
                    {texts.myself}
                  </Button>
                ) : null}
              </>
            )
          }
        >
          <p>{isOwner(person) ? texts.waitsText : texts.waitsTextHelper}</p>
        </Note>
      ) : null}
      {wait ? refused : null}
      {no === undefined ? null : isLost(no.no) ? (
        <Note kind="error" title={texts.myselfNotKnown}>
          <p>{texts.againOnce}</p>
        </Note>
      ) : (
        <Refused no={no.no} title={texts.myselfNot} />
      )}
      <Outcome>{isNoted ? <p>{texts.waitNoMore}</p> : null}</Outcome>
    </KeepKeys>
  );
}
