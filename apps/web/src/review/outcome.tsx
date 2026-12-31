import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  ROUTES,
  type LettersToCheck,
  type NamedLetter,
  type PersonLine,
  type RefusedLetter,
  type RequestLine,
  type SendingEnded,
} from '@unlisted/core';
import { titleOf } from '../dashboard/thing-rows.js';
import { thingsToDo } from '../dashboard/things.js';
import { asShown, nameOnly, partOf } from '../letters/letters.js';
import { Refused, type No } from '../letters/refused.js';
import { isOwner, pageOf, WHAT_HAPPENED } from '../navigation/people.js';
import { LeadsTo } from '../navigation/planned.js';
import { useFollow } from '../server/use-follow.js';
import type { Again } from '../server/use-server.js';
import { useSaving, useServer } from '../server/use-server.js';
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
  Question,
  Row,
  RowGroup,
  WithCode,
  Words,
  useNarrow,
  type IconName,
} from '../ui/index.js';
import { endingOf, kindTexts, stillThere, within } from './plan.js';
import { texts } from './texts.js';

type Said = keyof typeof texts.noted;

const GROUPS: readonly (readonly [keyof typeof texts.group, IconName])[] = [
  ['open', 'warning'],
  ['toTell', 'waiting'],
  ['notDelivered', 'warning'],
  ['refused', 'warning'],
  ['stillWait', 'waiting'],
  ['went', 'check'],
  ['setAside', 'cross'],
];

/** Every letter of the last send, under what happened to it. */
export function OutcomeList(props: {
  readonly personId: string;
  readonly ended: SendingEnded;
  readonly email: string | undefined;
  readonly open: string | undefined;
  readonly now: Date;
}): ReactElement {
  const { personId, ended, email, open, now } = props;
  const narrow = useNarrow();
  const { title } = endingOf(ended);
  const groups: Readonly<Record<keyof typeof texts.group, readonly NamedLetter[]>> = {
    ...ended,
    refused: [...ended.refusedWhenAsked, ...ended.refused],
  };
  return (
    <>
      <PageTitle
        lead={
          <>
            {ended.at === undefined ? null : texts.when(capital(moment(ended.at, now)), email)}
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
              const end = letter.kind === 'first-letter' ? {} : { end: kindTexts(letter.kind).one };
              return (
                <Row
                  key={part}
                  compact
                  href={pageOf.letter(personId, part)}
                  title={letter.company}
                  {...end}
                  quiet={name === 'setAside'}
                  current={part === open}
                />
              );
            })}
          </RowGroup>
        );
      })}
    </>
  );
}

/** What came of the last send, what somebody has to say about it, and what to do now. */
export function OutcomePane(props: {
  readonly person: PersonLine;
  readonly ended: SendingEnded;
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
}): ReactElement {
  const { person, ended, list, requests, now, onLetters, onAllTheSame } = props;
  const { open, setAside, stopped, toTell } = ended;
  const ending = endingOf(ended);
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
  const place = useRef<HTMLDivElement>(null);
  const onNoted = (says: string) => {
    setNoted(says);
    // The buttons go away with the question, and the keys have to go on from here.
    place.current?.focus();
  };
  const lead = code === undefined ? ending.lead : <WithCode sentence={ending.lead} code={code} />;
  return (
    <>
      <PageTitle lead={lead}>{ending.headline}</PageTitle>
      <div ref={place} tabIndex={-1}>
        <Outcome>{noted === undefined ? null : <p>{noted}</p>}</Outcome>
      </div>

      {open.map((letter) => (
        <OpenQuestion
          key={partOf(letter)}
          person={person}
          sendId={ended.id}
          letter={letter}
          noAnswer={noAnswer}
          again={props.again}
          onNoted={onNoted}
        />
      ))}
      {toTell.map((letter) => (
        <Telling
          key={partOf(letter)}
          person={person}
          sendId={ended.id}
          letter={letter}
          hasFailed={ended.canCloseAnyway}
          again={props.again}
          onNoted={onNoted}
        />
      ))}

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
            <Button onClick={onAllTheSame}>{texts.allTheSame}</Button>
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
        canSetAside={canAsk}
        onChanged={props.again}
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
        canSetAside={canAsk && refused.length > 1}
        onChanged={props.again}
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
              ? texts.restNoTurn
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

/** Sends what somebody said about one letter, and shows what the server makes of it. */
function useSaying(props: {
  readonly person: PersonLine;
  readonly sendId: string;
  readonly letter: NamedLetter;
  readonly again: Again;
  readonly onNoted: (says: string) => void;
}) {
  const { person, sendId, letter, again, onNoted } = props;
  const server = useServer();
  const { saving, save } = useSaving();
  const [no, setNo] = useState<No>();
  const say = (said: Said) => {
    save(async () => {
      setNo(undefined);
      const sent = await server.send(ROUTES.sayWhatWent, {
        params: { personId: person.id },
        body: { sendId, letters: [nameOnly(letter)], said },
      });
      if (sent.ok) onNoted(texts.noted[said](letter.company));
      else setNo(sent);
      // Also after a no: somebody else can have answered, or only this answer got lost.
      await again();
      return undefined;
    });
  };
  return {
    say,
    saving,
    problem: no === undefined ? null : <Refused no={no} title={texts.notNoted} />,
  };
}

/** Nobody knows whether this one went. Only the person can find out, and nothing goes until they have said. */
function OpenQuestion(
  props: Parameters<typeof useSaying>[0] & {
    readonly letter: SendingEnded['open'][number];
    /** That is why it stopped there. */
    readonly noAnswer: boolean;
  },
): ReactElement {
  const { person, letter, noAnswer } = props;
  const { say, saving, problem } = useSaying(props);
  const button = (said: Said, label: string) => (
    <Button
      disabled={saving}
      onClick={() => {
        say(said);
      }}
    >
      {label}
    </Button>
  );
  const answers: ReactNode =
    letter.said === 'cannot-tell' ? (
      <>
        <p>{texts.thenWhat}</p>
        <Buttons>{button('send-again', texts.sendAgain)}</Buttons>
        <p>{texts.sendAgainText}</p>
        <Buttons>{button('count-as-sent', texts.countAsSent)}</Buttons>
        <p>{texts.countAsSentText}</p>
      </>
    ) : (
      <Buttons>
        {button('went', texts.itWent)}
        {button('did-not-go', texts.itDidNot)}
        {button('cannot-tell', texts.cannotTell)}
      </Buttons>
    );
  return (
    <Card title={texts.didItGo(within(letter))}>
      {letter.said === 'cannot-tell' ? null : (
        <p>
          {noAnswer ? texts.didItGoNoAnswer : texts.didItGoText} <b>{texts.lookIntoSent}</b>{' '}
          {texts.ifThere}
        </p>
      )}
      {isOwner(person) ? answers : <p>{texts.onlyOwnerSays}</p>}
      {problem}
    </Card>
  );
}

/** Somebody has said that it went, and the removal tool has to learn it before anything else goes. */
function Telling(
  props: Parameters<typeof useSaying>[0] & {
    /** Nothing tells it any more. */
    readonly hasFailed: boolean;
  },
): ReactElement {
  const { person, letter, hasFailed } = props;
  const { say, saving, problem } = useSaying(props);
  if (!hasFailed) {
    return (
      <Card title={texts.telling(letter.company)}>
        <p>{texts.tellingText}</p>
        {problem}
      </Card>
    );
  }
  return (
    <Card title={texts.notTold(letter.company)}>
      <p>{texts.notToldText}</p>
      {isOwner(person) ? (
        <Buttons>
          <Button
            look="main"
            disabled={saving}
            onClick={() => {
              say('went');
            }}
          >
            {texts.tryAgain}
          </Button>
          <Button
            disabled={saving}
            onClick={() => {
              say('close-anyway');
            }}
          >
            {texts.closeAnyway}
          </Button>
        </Buttons>
      ) : null}
      {problem}
    </Card>
  );
}

/** Letters that the mail server did not take, and one press that sets all of them aside. */
function NotTaken(props: {
  readonly personId: string;
  readonly letters: readonly RefusedLetter[];
  readonly title: string;
  readonly text: string;
  readonly canSetAside: boolean;
  readonly more?: ReactNode;
  readonly onChanged: Again;
}): ReactElement | null {
  const { personId, letters, title, text, canSetAside, more, onChanged } = props;
  const server = useServer();
  const follow = useFollow(personId);
  const { saving, save } = useSaving();
  const [asks, setAsks] = useState<readonly RefusedLetter[]>();
  const [no, setNo] = useState<No>();
  const [says, setSays] = useState<{ readonly isDone: boolean; readonly text: string }>();

  const setAside = (those: readonly RefusedLetter[]) => {
    save(async () => {
      setNo(undefined);
      setSays(undefined);
      const params = { personId };
      const body = { letters: those.map(asShown) };
      const sent = await server.send(ROUTES.setAsideLetters, { params, body });
      setAsks(undefined);
      if (!sent.ok) {
        setNo(sent);
      } else {
        const run = await follow(sent.answer);
        const stayed = run?.needs?.reason === 'letters-stayed' ? run.needs.letters : [];
        if (stayed.length > 0) {
          const names = stayed.map(({ company }) => company).join(', ');
          setSays({ isDone: false, text: texts.asideStayed(names) });
        } else if (run?.state === 'done' && run.needs === undefined) {
          setSays({ isDone: true, text: texts.asideAllDone });
        } else {
          setSays({ isDone: false, text: texts.tryLater });
        }
      }
      await onChanged();
      return undefined;
    });
  };

  const outcome = (
    <>
      {no === undefined ? null : <Refused no={no} title={texts.asideNot} />}
      {says?.isDone === false ? (
        <Note kind="error" title={texts.asideNot}>
          <p>{says.text}</p>
        </Note>
      ) : null}
      <Outcome>{says?.isDone === true ? says.text : null}</Outcome>
    </>
  );
  if (letters.length === 0) return outcome;
  return (
    <>
      <Card title={title}>
        <p>{text}</p>
        {more}
        {canSetAside ? (
          <Button
            disabled={saving}
            onClick={() => {
              setAsks(letters);
            }}
          >
            {saving ? texts.settingAside : texts.asideAll(letters.length)}
          </Button>
        ) : null}
      </Card>
      {outcome}
      {asks === undefined ? null : (
        <Question
          title={texts.asideAllTitle(asks.length)}
          yes={texts.asideAllYes(asks.length)}
          busy={saving}
          onYes={() => {
            setAside(asks);
          }}
          onClose={() => {
            setAsks(undefined);
          }}
        >
          {asks.map((letter) => (
            <p key={partOf(letter)}>{texts.asideMeans[letter.kind](letter.company)}</p>
          ))}
          <p>{texts.asideAllText}</p>
        </Question>
      )}
    </>
  );
}
