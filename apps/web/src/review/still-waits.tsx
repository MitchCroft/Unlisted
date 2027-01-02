import type { ReactElement } from 'react';
import type { PersonLine, WaitingLetterAnswer } from '@unlisted/core';
import { didNotWorkText } from '../letters/letters.js';
import { texts as letterTexts } from '../letters/texts.js';
import type { SentByHand } from '../letters/use-sent-by-hand.js';
import { isOwner } from '../navigation/people.js';
import { Button, Note } from '../ui/index.js';
import { canBeLeftOut, identityOf } from './plan.js';
import { texts } from './texts.js';
import { NotSetAside, type SetAside } from './use-set-aside.js';

/**
 * Says beside a letter that it still waits although somebody set it aside or sent it, and offers the same
 * once more. The page has both hooks, so that what comes of a press is not lost when another letter is opened.
 */
export function StillWaits(props: {
  readonly person: PersonLine;
  readonly letter: WaitingLetterAnswer;
  /** It is left out of the next send. */
  readonly isAside: boolean;
  readonly setAside: SetAside;
  readonly byHand: SentByHand;
}): ReactElement | null {
  const { person, letter, isAside, setAside, byHand } = props;
  const says = didNotWorkText(letter);
  if (says === undefined) return null;
  const isAboutThis = (one: Parameters<typeof identityOf>[0]) =>
    identityOf(one) === identityOf(letter);
  const isSent = letter.didNotWork === 'mark-sent';
  const button = isSent ? (
    person.mayDo === 'view' ? undefined : (
      <Button
        disabled={byHand.saving}
        onClick={() => {
          byHand.iSentIt(letter);
        }}
      >
        {byHand.saving ? letterTexts.noting : letterTexts.iSentIt}
      </Button>
    )
  ) : isOwner(person) && canBeLeftOut(letter) ? (
    <Button
      disabled={setAside.saving}
      onClick={() => {
        setAside.ask([letter]);
      }}
    >
      {setAside.saving ? texts.settingOneAside : texts.asideNow}
    </Button>
  ) : undefined;
  return (
    <>
      <Note
        kind="warning"
        title={says.title}
        {...(button === undefined ? {} : { actions: button })}
      >
        <p>
          {says.text(letter.company)}
          {isSent || isAside ? null : ` ${texts.goesAlong}`}
        </p>
      </Note>
      {isSent && byHand.problem !== undefined && isAboutThis(byHand.problem.letter)
        ? byHand.problem.says
        : null}
      {setAside.last?.letters.some(isAboutThis) === true ? (
        <NotSetAside last={setAside.last} title={texts.asideNotOne} />
      ) : null}
    </>
  );
}
