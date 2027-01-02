import type { ReactElement } from 'react';
import type { LettersToCheck, PersonAnswer } from '@unlisted/core';
import { placeOf } from '../letters/letters.js';
import { oldDetailsTexts } from '../letters/old-details-texts.js';
import { longDay } from '../time/dates.js';
import { Before, Question } from '../ui/index.js';
import { canBeLeftOut, kindsInWords, within, type Plan } from './plan.js';
import { texts } from './texts.js';

/** So many are named one by one. */
const NAMED = 5;

/** The last question before letters go: how many, to whom, what that tells, and that nobody can stop it. */
export function SendQuestion(props: {
  readonly plan: Plan;
  /** How many of those that are set aside say something else since. */
  readonly reworded: number;
  readonly today: LettersToCheck['today'];
  /** How many wait that the removal tool has no checked way for. They are approved too. */
  readonly notCovered: number;
  readonly person: PersonAnswer;
  /** Without asking the mail server first. */
  readonly allTheSame: boolean;
  readonly busy: boolean;
  readonly onYes: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { plan, reworded, today, notCovered, person, allTheSame, busy, onYes, onClose } = props;
  const { aside, companies, firstTime, goes, kinds, stay } = plan;
  const { displayName, details } = person;
  const toNewAddress = stay.filter((letter) => !canBeLeftOut(letter));
  const again = stay.filter((letter) => canBeLeftOut(letter) && letter.wentAlready !== undefined);
  const answered = stay.flatMap(({ answeredUnclearly, company }) =>
    answeredUnclearly === undefined
      ? []
      : [texts.hasAnswered(company, longDay(answeredUnclearly.at))],
  );
  const byHand = stay.filter(({ didNotWork }) => didNotWork === 'mark-sent');
  const notAside = stay.filter(({ didNotWork }) => didNotWork === 'set-aside');
  const old = stay.filter(({ oldDetails }) => oldDetails?.isCertain === true);
  const unsure = stay.filter(({ oldDetails }) => oldDetails?.isCertain === false).length;
  const followUps = stay.filter(({ followUp }) => followUp !== undefined).length;
  const held = plan.today.heldBack + plan.today.followUpsHeldBack;
  return (
    <Question
      wide
      big
      title={
        allTheSame ? texts.allTheSameTitle : texts.sendTitle(goes, details?.name ?? displayName)
      }
      yes={texts.yesSend(goes, companies)}
      onYes={onYes}
      busy={busy}
      onClose={onClose}
    >
      <Before
        rows={[
          {
            name: texts.whatGoes,
            value: texts.goes(kindsInWords(kinds), companies, details?.email ?? ''),
          },
          ...(allTheSame
            ? [
                {
                  name: texts.cost,
                  value: (
                    <>
                      <b>{texts.costAll(followUps, stay.length > followUps)}</b> {texts.costFirst}{' '}
                      {texts.onlyNow}
                    </>
                  ),
                },
              ]
            : []),
          ...(held === 0
            ? []
            : [{ name: texts.waits, value: <HeldBack plan={plan} limit={today.limit} /> }]),
          ...(firstTime === 0 || details === undefined
            ? []
            : [
                {
                  name: texts.whoLearns,
                  value: (
                    <>
                      <b>{texts.firstTime(firstTime)}</b> {texts.firstTimeMore(firstTime)}
                      <span>
                        <mark>{details.name}</mark> <mark>{details.email}</mark>{' '}
                        <mark>{placeOf(details)}</mark>
                      </span>
                    </>
                  ),
                },
              ]),
          ...(aside.length === 0
            ? []
            : [
                {
                  name: texts.whatAside,
                  value: (
                    <b>
                      {aside
                        .slice(0, NAMED)
                        .map(({ kind, company }) => texts.asideShort[kind](company))
                        .join(' ')}
                      {aside.length > NAMED ? ` ${texts.moreAside(aside.length - NAMED)}` : null}
                      {reworded === 0 ? null : ` ${texts.reworded(reworded)}`}
                    </b>
                  ),
                },
              ]),
          ...(notAside.length === 0
            ? []
            : [
                {
                  name: texts.notAside,
                  value: (
                    <b>
                      {notAside
                        .slice(0, NAMED)
                        .map(({ company }) => texts.goesAnyway(company))
                        .join(' ')}
                      {notAside.length > NAMED
                        ? ` ${texts.moreNotAside(notAside.length - NAMED)}`
                        : null}
                    </b>
                  ),
                },
              ]),
          ...(answered.length === 0
            ? []
            : [
                {
                  name: texts.haveAnswered,
                  value: (
                    <>
                      <b>
                        {answered.slice(0, NAMED).join(' ')}
                        {answered.length > NAMED
                          ? ` ${texts.moreAnswered(answered.length - NAMED)}`
                          : null}
                      </b>{' '}
                      {texts.stillFits(answered.length)}
                    </>
                  ),
                },
              ]),
          ...(old.length + unsure === 0
            ? []
            : [
                {
                  name: oldDetailsTexts.asked,
                  value: (
                    <>
                      {old.length === 0 ? null : (
                        <b>
                          {old
                            .slice(0, NAMED)
                            .map((letter) => oldDetailsTexts.has(within(letter)))
                            .join(' ')}
                          {old.length > NAMED
                            ? ` ${oldDetailsTexts.moreHave(old.length - NAMED)}`
                            : null}
                        </b>
                      )}{' '}
                      {unsure === 0 ? null : oldDetailsTexts.cannotTell(unsure, old.length === 0)}
                    </>
                  ),
                },
              ]),
          ...(toNewAddress.length === 0
            ? []
            : [
                {
                  name: texts.goesAgain,
                  value: (
                    <b>
                      {toNewAddress
                        .slice(0, NAMED)
                        .map(({ company, to }) => texts.toNewAddress(company, to))
                        .join(' ')}
                      {toNewAddress.length > NAMED
                        ? ` ${texts.moreNewAddresses(toNewAddress.length - NAMED)}`
                        : null}
                    </b>
                  ),
                },
              ]),
          ...(again.length + byHand.length === 0
            ? []
            : [
                {
                  name: texts.perhapsTwice,
                  value: [
                    ...byHand.map(({ company }) => texts.sentByHand(company)),
                    ...again.map(({ company, wentAlready }) =>
                      (wentAlready?.countedAsSent === true ? texts.twiceCounted : texts.twice)(
                        company,
                        wentAlready?.at && longDay(wentAlready.at),
                      ),
                    ),
                  ].join(' '),
                },
              ]),
          ...(notCovered === 0
            ? []
            : [{ name: texts.notCovered, value: texts.notCoveredToo(notCovered) }]),
          { name: texts.noWayBack, value: texts.noWayBackText },
        ]}
      />
    </Question>
  );
}

/** What does not go today, and when it can. */
export function HeldBack(props: { readonly plan: Plan; readonly limit: number }): ReactElement {
  const { plan, limit } = props;
  const { followUpsHeldBack, heldBack } = plan.today;
  return (
    <>
      {plan.goes === 0 ? texts.noneToday(limit) : texts.heldBack(plan.goes, heldBack, limit)}
      {followUpsHeldBack === 0 ? null : ` ${texts.followUpsHeldBack(followUpsHeldBack)}`}
    </>
  );
}
