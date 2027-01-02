import { memo, type ReactElement, type ReactNode } from 'react';
import type {
  LettersToCheck,
  PersonAnswer,
  PersonLine,
  WaitingLetterAnswer,
  WhyNotSend,
} from '@unlisted/core';
import { KINDS, didNotWorkText, partOf } from '../letters/letters.js';
import { oldDetailsTexts } from '../letters/old-details-texts.js';
import { texts as letterTexts } from '../letters/texts.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { AppLink, Button, Buttons, Note, Row, RowGroup } from '../ui/index.js';
import { HeldBack } from './send-question.js';
import { identityOf, kindTexts, notCoveredIn, type Plan } from './plan.js';
import { texts, whyNot } from './texts.js';

/** Every letter that waits, by kind. A list of 700 is drawn whole, because all of them go together. */
export const LetterRows = memo(function LetterRows(props: {
  readonly personId: string;
  readonly letters: readonly WaitingLetterAnswer[];
  readonly isAside: ReadonlySet<string>;
  /** Those of `isAside` that say something else since. */
  readonly isReworded: ReadonlySet<string>;
  /** What was there before the page looked again. Undefined while it has not. */
  readonly seen: ReadonlySet<string> | undefined;
  readonly notTaken: ReadonlySet<string>;
  /** The letter that is open. */
  readonly open: string | undefined;
}): ReactElement {
  const { personId, letters, isAside, isReworded, seen, notTaken, open } = props;
  const says = (letter: WaitingLetterAnswer): string | undefined => {
    const identity = identityOf(letter);
    if (isAside.has(identity)) return isReworded.has(identity) ? texts.isReworded : texts.isAside;
    const undone = didNotWorkText(letter);
    if (undone !== undefined) return undone.end;
    if (seen !== undefined && !seen.has(identity)) return texts.isNew;
    const isOld = letter.oldDetails?.isCertain === true;
    if (letter.goesAgain !== undefined) return isOld ? texts.goesAgainOld : texts.goesAgain;
    if (isOld) return oldDetailsTexts.row;
    if (letter.wentAlready !== undefined) {
      return letter.wentAlready.countedAsSent === true ? texts.countedBefore : texts.wentBefore;
    }
    // That the newest details are not in the letters yet is about all of them, and each says so itself.
    const isUnsure = letter.oldDetails !== undefined && letter.oldDetails.isBehind !== true;
    if (isUnsure) return oldDetailsTexts.rowUnsure;
    return notTaken.has(identity) ? texts.notTaken : undefined;
  };
  return (
    <>
      {KINDS.map((kind) => {
        const those = letters.filter((letter) => letter.kind === kind);
        if (those.length === 0) return null;
        const { does, many, one } = kindTexts(kind);
        return (
          <RowGroup
            key={kind}
            title={those.length === 1 ? one : many}
            hint={does}
            count={those.length}
          >
            {those.map((letter) => {
              const end = says(letter);
              const part = partOf(letter);
              return (
                <Row
                  key={part}
                  compact
                  href={pageOf.letter(personId, part)}
                  title={letter.company}
                  {...endOf(end)}
                  out={isAside.has(identityOf(letter))}
                  current={part === open}
                />
              );
            })}
          </RowGroup>
        );
      })}
    </>
  );
});

/** Those that no press here sends, with the way to the steps for each. */
export function ByHandRows(props: {
  readonly personId: string;
  readonly letters: LettersToCheck['letters'];
}): ReactElement | null {
  const those = props.letters.filter(({ byHandOnly }) => byHandOnly);
  if (those.length === 0) return null;
  return (
    <RowGroup title={texts.byHand} hint={texts.byHandHint} count={those.length}>
      {those.map((letter) => (
        <Row
          key={partOf(letter)}
          compact
          href={pageOf.letterByHand(props.personId, partOf(letter))}
          title={letter.company}
          end={endByHand(letter)}
        />
      ))}
    </RowGroup>
  );
}

/** Those that wait and do not go. Each leads to its company, where its text is. */
export function NotCoveredRows(props: {
  readonly personId: string;
  readonly letters: LettersToCheck['letters'];
}): ReactElement | null {
  const those = notCoveredIn(props.letters);
  if (those.length === 0) return null;
  return (
    <RowGroup title={texts.notCovered} hint={texts.notCoveredHint} count={those.length}>
      {those.map((letter) => (
        <Row
          key={partOf(letter)}
          compact
          href={pageOf.open(props.personId, letter.ref)}
          title={letter.company}
          end={kindTexts(letter.kind).one}
        />
      ))}
    </RowGroup>
  );
}

function endByHand(letter: WaitingLetterAnswer): string {
  const kind = kindTexts(letter.kind).one;
  const undone = didNotWorkText(letter)?.end;
  return undone === undefined ? kind : letterTexts.kindAnd(kind, undone);
}

const endOf = (end: string | undefined) => (end === undefined ? {} : { end });

/** While the work is on hold, or something else has to be done first, the server would not do it. */
const canSetAside = (why: WhyNotSend | undefined): boolean =>
  why === undefined ||
  [
    'no-consent',
    'no-mailbox',
    'sends-by-hand',
    'mailbox-not-ready',
    'folder-behind',
    'not-chosen',
  ].includes(why);

/** Below the list: what goes, and the button, or why nothing can go and the way to repair it. */
export function SendFoot(props: {
  readonly person: PersonLine;
  readonly details: PersonAnswer['details'];
  readonly list: LettersToCheck;
  readonly plan: Plan;
  /** How many of those that are set aside say something else since. */
  readonly reworded: number;
  /** Somebody has said that letters went, and what came of them says how far that is. */
  readonly hasToTell: boolean;
  /** What is missing before a send is being done. Undefined while nobody knows. */
  readonly isAtWork: boolean | undefined;
  /** The last work of that kind did not work, and nothing else on the page says so. */
  readonly hasFailed: boolean;
  readonly onSend: () => void;
  readonly onSee: () => void;
  readonly onTakeOut: () => void;
  readonly isTakingOut: boolean;
  /** Sets all of them aside at once, without a send. */
  readonly onSetAside: () => void;
  readonly isSettingAside: boolean;
}): ReactElement {
  const { person, details, list, plan, onSend, onSee, onTakeOut, isTakingOut } = props;
  const { hasFailed, hasToTell, isAtWork, isSettingAside, onSetAside, reworded } = props;
  const { aside, firstTime, goes, stay, today } = plan;
  const { id } = person;
  const isOut = stay.length === 0 && aside.length > 0;
  // Only "Send" keeps what was set aside. Without a letter that goes, this does.
  const setAside =
    isOut && isOwner(person) && canSetAside(list.whyNotSend) ? (
      <>
        <strong>{texts.allAside(aside.length)}</strong>
        <p>{texts.notKept}</p>
        <Button look="main" size="big" wide disabled={isSettingAside} onClick={onSetAside}>
          {isSettingAside
            ? aside.length === 1
              ? texts.settingOneAside
              : texts.settingAside
            : texts.asideAll(aside.length)}
        </Button>
      </>
    ) : null;
  const changed = reworded === 0 ? null : <p>{texts.reworded(reworded)}</p>;
  if (list.whyNotSend !== undefined) {
    const ways: Partial<Record<WhyNotSend, ReactNode>> = {
      'on-hold': (
        <AppLink href={pageOf.overview(id)} className="ui-button">
          {texts.toOverview}
        </AppLink>
      ),
      'no-consent': <LeadsTo personId={id} page={pageOf.setUp} label={texts.agree} />,
      'open-question': (
        <Button look="main" onClick={onSee}>
          {texts.sayWhat}
        </Button>
      ),
      ...(hasToTell ? { 'still-telling': <Button onClick={onSee}>{texts.see}</Button> } : {}),
      'letters-on-their-way': <Button onClick={onSee}>{texts.see}</Button>,
      'no-mailbox': (
        <>
          <LeadsTo personId={id} page={pageOf.mailbox} label={texts.connect} />
          <LeadsTo
            personId={id}
            page={pageOf.lettersByHand}
            look="plain"
            label={texts.sendYourself}
          />
        </>
      ),
      'sends-by-hand': (
        <>
          <LeadsTo personId={id} page={pageOf.lettersByHand} label={texts.sendYourself} />
          <LeadsTo personId={id} page={pageOf.mailbox} look="plain" label={texts.connect} />
        </>
      ),
      'mailbox-not-ready': <LeadsTo personId={id} page={pageOf.mailbox} label={texts.toMailbox} />,
      ...(isAtWork === false
        ? {
            'folder-behind': (
              <Button look="main" onClick={onTakeOut}>
                {isTakingOut ? texts.puttingThemIn : texts.putIn}
              </Button>
            ),
          }
        : {}),
      ...(isAtWork === true && !isTakingOut
        ? {}
        : {
            'not-chosen': (
              <Button look="main" onClick={onTakeOut}>
                {isTakingOut ? texts.takingOut : texts.takeOut}
              </Button>
            ),
          }),
    };
    const more =
      list.whyNotSend === 'still-telling' && !hasToTell
        ? texts.looksAgain
        : list.whyNotSend === 'folder-behind' && isAtWork !== undefined
          ? isAtWork
            ? texts.puttingIn
            : texts.putInText
          : list.whyNotSend === 'not-chosen' && isAtWork === true
            ? texts.areTakenOut
            : undefined;
    const notDone: Partial<Record<WhyNotSend, string>> = {
      'folder-behind': texts.notPutIn,
      'not-chosen': texts.notTakenOut,
    };
    const failed =
      hasFailed && isAtWork === false && !isTakingOut ? notDone[list.whyNotSend] : undefined;
    const way = isOwner(person) ? ways[list.whyNotSend] : undefined;
    return (
      <>
        <strong>{whyNot(list.whyNotSend)}</strong>
        {failed === undefined ? null : <p>{failed}.</p>}
        {more === undefined ? null : <p>{more}</p>}
        {way === undefined ? null : <Buttons>{way}</Buttons>}
        {changed}
        {setAside}
      </>
    );
  }
  if (setAside !== null) {
    return (
      <>
        {changed}
        {setAside}
      </>
    );
  }
  const held = today.heldBack + today.followUpsHeldBack;
  return (
    <>
      {aside.length === 0 ? null : <strong>{texts.aside(aside.length)}</strong>}
      {changed}
      {held === 0 ? null : (
        <p>
          <HeldBack plan={plan} limit={list.today.limit} />
        </p>
      )}
      <p className="ui-wide-only">
        {texts.facts(details?.name ?? person.displayName, details?.email ?? '')}
        {firstTime === 0 ? null : ` ${texts.firstTime(firstTime)}`}
      </p>
      <Button look="main" size="big" wide disabled={goes === 0} onClick={onSend}>
        {texts.send(goes, aside.length === 0 && goes === stay.length)}
      </Button>
      <p className="ui-wide-only">{texts.askedAgain}</p>
    </>
  );
}

/** Says something about letters that cannot be read. */
export function DamagedLetters({ count }: { readonly count: number }): ReactElement | null {
  return count === 0 ? null : (
    <Note kind="warning" title={texts.damaged(count)}>
      <p>{texts.damagedText}</p>
    </Note>
  );
}
