import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  type LettersToCheck,
  type NamedLetter,
  type PersonLine,
  type RefusedLetter,
  type RequestLine,
  type SendingEnded,
} from '@unlisted/core';
import { titleOf } from '../dashboard/thing-rows.js';
import { thingsToDo } from '../dashboard/things.js';
import { partOf } from '../letters/letters.js';
import { isOwner, pageOf, WHAT_HAPPENED } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import type { Again } from '../server/use-server.js';
import { capital, longDay, moment, startOfDay, until } from '../time/dates.js';
import {
  AppLink,
  Button,
  Buttons,
  Card,
  Days,
  Note,
  Outcome,
  PageTitle,
  Row,
  RowGroup,
  SmallText,
  WithCode,
  Words,
  useNarrow,
  type IconName,
} from '../ui/index.js';
import {
  canBeLeftOut,
  endingOf,
  hasTakenAnother,
  identityOf,
  kindTexts,
  onlyCounted,
  planOf,
  stillThere,
} from './plan.js';
import { InDoubt, NotNotedNote, type NotNoted } from './in-doubt.js';
import { texts, whyNot } from './texts.js';
import { NotSetAside, useSetAside } from './use-set-aside.js';

const NONE_ASIDE: ReadonlySet<string> = new Set();

const GROUPS: readonly (readonly [keyof typeof texts.group, IconName])[] = [
  ['open', 'warning'],
  ['notReadable', 'warning'],
  ['toTell', 'waiting'],
  ['notDelivered', 'warning'],
  ['refused', 'warning'],
  ['stillWait', 'waiting'],
  ['counted', 'waiting'],
  ['went', 'check'],
  ['setAside', 'cross'],
];

/** Every letter of the last send, under what happened to it. */
export function OutcomeList(props: {
  readonly personId: string;
  readonly ended: SendingEnded;
  /** It was on its way already when somebody pressed "Send" here. */
  readonly isOther: boolean;
  readonly open: string | undefined;
  readonly now: Date;
}): ReactElement {
  const { personId, ended, isOther, open, now } = props;
  const narrow = useNarrow();
  const { elsewhere, title } = endingOf(ended);
  const counted = onlyCounted(ended);
  const isCounted = new Set(counted.map(partOf));
  const isReadable = ended.folderUnreadable !== true;
  const groups: Readonly<Record<keyof typeof texts.group, readonly NamedLetter[]>> = {
    ...ended,
    open: isReadable ? ended.open : [],
    notReadable: isReadable ? [] : ended.open,
    counted,
    went: ended.went.filter((letter) => !isCounted.has(partOf(letter))),
    refused: [...ended.refusedWhenAsked, ...ended.refused],
  };
  return (
    <>
      <PageTitle
        lead={
          <>
            {ended.at === undefined ? null : capital(moment(ended.at, now))}
            {/* A phone shows one of the two, and a computer shows both. */}
            {narrow || open !== undefined ? (
              <>
                {' '}
                <AppLink href={pageOf.letter(personId, WHAT_HAPPENED)}>
                  {texts.whatHappened}
                </AppLink>
              </>
            ) : null}
          </>
        }
      >
        {title}
      </PageTitle>
      {isOther ? <Note>{texts.wasOnItsWay}</Note> : null}
      {GROUPS.map(([name, icon]) => {
        const letters = groups[name];
        return letters.length === 0 ? null : (
          <RowGroup
            key={name}
            title={texts.group[name]}
            icon={icon}
            indent={false}
            count={letters.length}
          >
            {letters.map((letter) => {
              const part = partOf(letter);
              return (
                <Row
                  key={part}
                  compact
                  href={pageOf.letter(personId, part)}
                  title={letter.company}
                  end={kindTexts(letter.kind).one}
                  quiet={name === 'setAside'}
                  current={part === open}
                />
              );
            })}
          </RowGroup>
        );
      })}
      {elsewhere === 0 ? null : <SmallText>{texts.notNamed(elsewhere)}</SmallText>}
    </>
  );
}

/** What came of the last send, what somebody has to say about it, and what to do now. */
export function OutcomePane(props: {
  readonly person: PersonLine;
  readonly ended: SendingEnded;
  /** As for `OutcomeList`. A phone shows only one of the two. */
  readonly isOther: boolean;
  readonly list: LettersToCheck;
  /** Every request, for what comes next. Undefined while they are loading. */
  readonly requests: readonly RequestLine[] | undefined;
  readonly now: Date;
  /** The letters that wait can be looked at again. */
  readonly onLetters: (letter?: NamedLetter) => void;
  readonly onAllTheSame: () => void;
  readonly onTakeOut: () => void;
  readonly isTakingOut: boolean;
  /** Asks again what came of them, after somebody has said something. */
  readonly again: Again;
  /** Letters were set aside, or that did not work. */
  readonly onChanged: () => Promise<unknown>;
}): ReactElement {
  const { person, ended, isOther, list, requests, now, onLetters, onAllTheSame } = props;
  const narrow = useNarrow();
  const { open, setAside, stopped, toTell } = ended;
  // It stays known after those letters were set aside, when the server does not name them any more.
  const [tookAnother, setTookAnother] = useState<string>();
  if (hasTakenAnother(ended) && tookAnother !== ended.id) setTookAnother(ended.id);
  const ending = endingOf(ended, tookAnother === ended.id);
  const owner = isOwner(person);
  const code = stopped?.problemCode;
  const waiting = list.letters.filter(({ byHandOnly }) => !byHandOnly).length;
  const canAsk = owner && open.length === 0 && toTell.length === 0;
  const noAnswer = stopped?.why === 'server-unreachable';
  const isRest = ended.stillWait.length > 0 && ended.stillWait.length < ending.all;
  // What is said about the letters that wait already has the reason in it.
  const saysItself = noAnswer && isRest;
  const way = canAsk && !saysItself ? ending.reason?.way : undefined;
  const refused = stillThere(ended.refused, list.letters);
  const refusedWhenAsked = stillThere(ended.refusedWhenAsked, list.letters);
  const [noted, setNoted] = useState<string>();
  const [wrong, setWrong] = useState<NotNoted>();
  const place = useRef<HTMLDivElement>(null);
  // The buttons go away with the question, and the keys have to go on from here.
  const onNoted = (says: string) => {
    setNoted(says);
    place.current?.focus();
  };
  const onNotNoted = (now: NotNoted | undefined) => {
    setWrong(now);
    setNoted(undefined);
    if (now !== undefined) place.current?.focus();
  };
  const lead = code === undefined ? ending.lead : <WithCode sentence={ending.lead} code={code} />;
  return (
    <>
      <PageTitle lead={lead}>{ending.headline}</PageTitle>
      {isOther && narrow ? <Note>{texts.wasOnItsWay}</Note> : null}
      <div ref={place} tabIndex={-1}>
        <Outcome>{noted === undefined ? null : <p>{noted}</p>}</Outcome>
        {wrong === undefined ? null : <NotNotedNote {...wrong} />}
      </div>

      <InDoubt
        key={ended.id}
        person={person}
        ended={ended}
        again={props.again}
        now={now}
        onNoted={onNoted}
        onNotNoted={onNotNoted}
      />

      {ending.reason === undefined || saysItself ? null : (
        <Card title={ending.reasonTitle}>
          <p>{ending.reason.text}</p>
          {way === 'mailbox' ? (
            <Buttons>
              <LeadsTo
                personId={person.id}
                page={pageOf.mailbox}
                label={stopped?.why === 'wrong-password' ? texts.passwordAgain : texts.toMailbox}
              />
              <Button
                onClick={() => {
                  onLetters();
                }}
              >
                {texts.backToLetters}
              </Button>
            </Buttons>
          ) : way === 'details' ? (
            <Buttons>
              <LeadsTo personId={person.id} page={pageOf.setUp} label={texts.agree} />
            </Buttons>
          ) : way === 'all-the-same' && waiting > 0 ? (
            list.whyNotSend === undefined ? (
              <Button onClick={onAllTheSame}>{texts.allTheSame}</Button>
            ) : (
              <p>{whyNot(list.whyNotSend)}</p>
            )
          ) : way === 'take-out' && list.whyNotSend === 'not-chosen' ? (
            <Button look="main" onClick={props.onTakeOut}>
              {props.isTakingOut ? texts.takingOut : texts.takeOut}
            </Button>
          ) : null}
        </Card>
      )}

      {ended.notDelivered.map((letter) => {
        const isDoubtful = ended.doubtful.some((one) => partOf(one) === partOf(letter));
        const title = isDoubtful ? texts.doubtfulTitle : texts.notDeliveredTitle;
        return (
          <Card key={partOf(letter)} title={title(letter.company)}>
            <p>{isDoubtful ? texts.doubtfulText : texts.notDeliveredText}</p>
            <AppLink href={pageOf.letter(person.id, partOf(letter))} className="ui-button">
              {texts.seeCompany}
            </AppLink>
          </Card>
        );
      })}
      <NotTaken
        personId={person.id}
        letters={refusedWhenAsked}
        title={texts.askedMany(refusedWhenAsked.length)}
        text={texts.askedManyText}
        waiting={list.letters}
        canSetAside={canAsk}
        onChanged={props.onChanged}
      />
      <NotTaken
        personId={person.id}
        letters={refused}
        title={
          refused[0] !== undefined && refused.length === 1
            ? texts.refusedTitle(refused[0].company)
            : texts.refusedMany(refused.length)
        }
        text={refused.length === 1 ? texts.refusedText : texts.refusedManyText}
        waiting={list.letters}
        canSetAside={canAsk && refused.length > 1}
        onChanged={props.onChanged}
        {...(refused.length === 1
          ? {
              more: (
                <Button
                  onClick={() => {
                    onLetters(refused[0]);
                  }}
                >
                  {texts.seeLetter}
                </Button>
              ),
            }
          : {})}
      />
      {isRest ? (
        <Card title={texts.restWaits(ended.stillWait.length, false)}>
          <p>
            {stopped === undefined
              ? `${texts.restNoTurn(ended.stillWait.length)} ${
                  !owner
                    ? whyNot('only-the-owner')
                    : planOf(list, NONE_ASIDE).goes === 0
                      ? texts.restNotToday
                      : texts.restNow
                }`
              : saysItself
                ? texts.restLater
                : texts.restText}
          </p>
        </Card>
      ) : null}

      {ending.everythingWent ? <NextDays went={ended.went} requests={requests} now={now} /> : null}
      {setAside.length === 0 ? null : (
        <Words>
          <p>{setAside.map(({ kind, company }) => texts.asideShort[kind](company)).join(' ')}</p>
        </Words>
      )}
      {way === 'mailbox' ? null : (
        <WhatNow
          personId={person.id}
          waiting={waiting}
          isMain={open.length === 0 && way === undefined}
          requests={requests}
          onLetters={() => {
            onLetters();
          }}
        />
      )}
    </>
  );
}

/** When the companies that got a letter are due, the soonest first. */
function NextDays(props: {
  readonly went: readonly NamedLetter[];
  readonly requests: readonly RequestLine[] | undefined;
  readonly now: Date;
}): ReactElement | null {
  const { went, requests = [], now } = props;
  const refs = new Set(went.map(({ ref }) => ref));
  const days = new Map<
    string,
    { readonly next: NonNullable<RequestLine['next']>; readonly count: number }
  >();
  for (const { next, ref } of requests) {
    if (next === undefined || !refs.has(ref)) continue;
    const key = `${String(startOfDay(next.at))} ${next.what}`;
    days.set(key, { next, count: (days.get(key)?.count ?? 0) + 1 });
  }
  if (days.size === 0) return null;
  return (
    <Days
      title={texts.next}
      days={[...days.values()]
        .sort((a, b) => startOfDay(a.next.at) - startOfDay(b.next.at))
        .map(({ next, count }) => ({
          day: longDay(next.at),
          until: until(next.at, now),
          text: texts.forCompanies(count, texts.nextText[next.what]),
        }))}
    />
  );
}

function WhatNow(props: {
  readonly personId: string;
  /** Letters that can be checked. */
  readonly waiting: number;
  readonly isMain: boolean;
  readonly requests: readonly RequestLine[] | undefined;
  readonly onLetters: () => void;
}): ReactElement {
  const { personId, waiting, isMain, requests = [], onLetters } = props;
  const next = thingsToDo(requests).things.find(({ what }) => what !== 'check-letter');
  return (
    <Buttons>
      {waiting > 0 ? (
        <Button look={isMain ? 'main' : 'plain'} onClick={onLetters}>
          {texts.toWaiting(waiting)}
        </Button>
      ) : next === undefined ? null : (
        <AppLink
          href={pageOf.open(personId, next.open)}
          className={isMain ? 'ui-button ui-button-main' : 'ui-button'}
        >
          {texts.nextThing(titleOf(next))}
        </AppLink>
      )}
      <AppLink href={pageOf.overview(personId)} className="ui-button">
        {texts.toOverview}
      </AppLink>
    </Buttons>
  );
}

/** Letters that the mail server did not take, and one press that sets all of them aside. */
function NotTaken(props: {
  readonly personId: string;
  readonly letters: readonly RefusedLetter[];
  readonly title: string;
  readonly text: string;
  readonly canSetAside: boolean;
  /** They say which of them cannot be set aside. */
  readonly waiting: LettersToCheck['letters'];
  readonly more?: ReactNode;
  readonly onChanged: () => Promise<unknown>;
}): ReactElement {
  const { personId, letters, title, text, canSetAside, waiting, more, onChanged } = props;
  const always = new Set(waiting.filter((letter) => !canBeLeftOut(letter)).map(identityOf));
  const goAgain = letters.filter((letter) => always.has(identityOf(letter)));
  const canGo = letters.filter((letter) => !always.has(identityOf(letter)));
  const { ask, last, question, saving } = useSetAside(personId, onChanged);
  return (
    <>
      {letters.length === 0 ? null : (
        <Card title={title}>
          <p>{text}</p>
          {goAgain.length === 0 ? null : (
            <p>
              {texts.someGoAgain(goAgain.map(({ company }) => company).join(', '), goAgain.length)}
            </p>
          )}
          {more}
          {canSetAside && canGo.length > 0 ? (
            <Button
              disabled={saving}
              onClick={() => {
                ask(canGo);
              }}
            >
              {saving ? texts.settingAside : texts.asideAll(canGo.length)}
            </Button>
          ) : null}
        </Card>
      )}
      <NotSetAside last={last} title={texts.asideNot} />
      <Outcome>{last?.result.is === 'done' ? texts.asideAllDone : null}</Outcome>
      {question}
    </>
  );
}
