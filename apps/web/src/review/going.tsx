import type { ReactElement } from 'react';
import type { NamedLetter, Sending } from '@unlisted/core';
import { partOf } from '../letters/letters.js';
import { texts as letterTexts } from '../letters/texts.js';
import { pageOf } from '../navigation/people.js';
import {
  AppLink,
  Buttons,
  Note,
  PageTitle,
  Progress,
  Row,
  Rows,
  SmallText,
  Words,
} from '../ui/index.js';
import { kindTexts } from './plan.js';
import { texts } from './texts.js';

type OnItsWay = Extract<Sending, { state: 'waiting' | 'running' }>;

/** While they go: how many have gone. Of the others nobody knows yet, so the page says no more. */
export function GoingList(props: {
  readonly now: OnItsWay;
  /** What this page has sent. Undefined when it was opened later: then only those that went are known. */
  readonly approved: readonly NamedLetter[] | undefined;
  /** They were on their way already when somebody pressed "Send" here. */
  readonly isOther: boolean;
  readonly hasNoConnection: boolean;
}): ReactElement {
  const { now, approved, isOther, hasNoConnection } = props;
  const gone = new Set(now.went.map(partOf));
  const { forAnotherDay = 0 } = now;
  // When some wait for another day, the page does not know which ones go today.
  const others =
    forAnotherDay > 0 ? [] : (approved ?? []).filter((letter) => !gone.has(partOf(letter)));
  return (
    <>
      <PageTitle>{texts.sending(now.of)}</PageTitle>
      {isOther ? <Note>{texts.wasOnItsWay}</Note> : null}
      <Progress label={texts.progress} done={now.went.length} of={now.of} />
      <p role="status">{texts.haveGone(now.went.length, now.of)}</p>
      {forAnotherDay === 0 ? null : <SmallText>{texts.forAnotherDay(forAnotherDay)}</SmallText>}
      {hasNoConnection ? <SmallText>{texts.noConnection}</SmallText> : null}
      <Rows name={texts.each}>
        {now.went.map((letter) => (
          <Row
            key={partOf(letter)}
            compact
            title={letter.company}
            endIcon="check"
            end={letterTexts.kindAnd(kindTexts(letter.kind).one, texts.went)}
          />
        ))}
        {others.map((letter) => (
          <Row
            key={partOf(letter)}
            compact
            title={letter.company}
            quiet
            end={letterTexts.kindAnd(kindTexts(letter.kind).one, texts.notYet)}
          />
        ))}
      </Rows>
    </>
  );
}

/** One letter takes about this long. */
const SECONDS = 2;

export function GoingPane(props: {
  readonly personId: string;
  readonly now: OnItsWay;
  readonly hasNoConnection: boolean;
}): ReactElement {
  const { personId, now, hasNoConnection } = props;
  const left = Math.max(1, now.of - now.went.length) * SECONDS;
  return (
    <>
      <PageTitle lead={hasNoConnection ? undefined : texts.takes(left)}>{texts.leave}</PageTitle>
      <Words>
        <p>{hasNoConnection ? texts.leaveNoConnection : texts.goOn}</p>
        <p>{texts.ifWrong}</p>
      </Words>
      <Buttons>
        <AppLink href={pageOf.overview(personId)} className="ui-button">
          {texts.toOverview}
        </AppLink>
      </Buttons>
    </>
  );
}
