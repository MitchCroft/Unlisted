import { useDeferredValue, useMemo, useState, type ReactElement } from 'react';
import { ROUTES, type PersonAnswer, type SentLine } from '@unlisted/core';
import { useAskAbout, useIsOwn } from '../navigation/account.js';
import { pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { longDay, startOfDay } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  AppLink,
  Card,
  Columns,
  Empty,
  LetterText,
  LetterTools,
  ListTools,
  Note,
  PageTitle,
  PlainText,
  Row,
  RowGroup,
  Rows,
  SearchField,
  ShowAll,
  SmallText,
  useNarrow,
} from '../ui/index.js';
import { MarkSwitch, WholeLetter } from './letter-sheet.js';
import { partOf, toldBy } from './letters.js';
import { texts } from './texts.js';

/** One letter that went, with the last part of its address. */
interface Went {
  readonly part: string;
  readonly line: SentLine;
}

/** Every letter that went, by day, and one of them whole. Forms are among them, and never called letters. */
export function SentLetters(props: {
  readonly personId: string;
  /** The letter that is open, from the address. */
  readonly open?: string;
}): ReactElement {
  const { personId, open } = props;
  const asks = useAskAbout(personId);
  const loaded = useAnswer(ROUTES.sentLetters, asks);
  const person = useAnswer(ROUTES.person, asks);
  const now = useNow();
  const narrow = useNarrow();
  const [marks, setMarks] = useState(true);
  const answer = loaded.state === 'there' ? loaded.answer : undefined;
  const all = useMemo(() => withParts(answer?.sent ?? []), [answer]);
  const forms = all.filter(({ line }) => line.how === 'form').length;
  const counted = all.filter(({ line }) => line.countedAsSent === true).length;
  const chosen = open === undefined && !narrow ? all[0] : all.find(({ part }) => part === open);
  return (
    <PersonFrame personId={personId} current={pageOf.sent(personId)}>
      {() => (
        <Columns
          list={
            <>
              <PageTitle
                {...(answer !== undefined && all.length === 0 ? { lead: texts.noneSentLead } : {})}
              >
                {answer === undefined
                  ? texts.sentTab
                  : all.length === 0
                    ? texts.noneSent
                    : texts.sentTitle(all.length - forms - counted, counted)}
              </PageTitle>
              <WhenLoaded from={loaded} what={texts.sentWhat}>
                {({ damaged }) => (
                  <>
                    {damaged === 0 ? null : (
                      <Note kind="warning" title={texts.damagedSent(damaged)}>
                        <p>{texts.damagedSentText}</p>
                      </Note>
                    )}
                    {all.length === 0 ? null : (
                      <>
                        <SmallText>{texts.sentSmall(forms)}</SmallText>
                        <Found personId={personId} all={all} open={chosen?.part} now={now} />
                      </>
                    )}
                  </>
                )}
              </WhenLoaded>
            </>
          }
          pane={{
            name: texts.chosen,
            back: { href: pageOf.sent(personId), label: texts.sentTab },
            open: open !== undefined,
          }}
        >
          {chosen !== undefined ? (
            <OneSent
              key={chosen.part}
              personId={personId}
              line={chosen.line}
              person={person.state === 'there' ? person.answer : undefined}
              marks={marks}
              onMarks={setMarks}
            />
          ) : open !== undefined && answer !== undefined ? (
            <PageTitle lead={texts.goneSentText}>{texts.gone}</PageTitle>
          ) : null}
        </Columns>
      )}
    </PersonFrame>
  );
}

/** The search, and what it leaves, day by day. The browser has all of them, so it is as fast as somebody types. */
function Found(props: {
  readonly personId: string;
  readonly all: readonly Went[];
  readonly open: string | undefined;
  readonly now: Date;
}): ReactElement {
  const { personId, all, open, now } = props;
  const [typed, setTyped] = useState('');
  const search = useDeferredValue(typed).trim().toLowerCase();
  const found =
    search === '' ? all : all.filter(({ line }) => line.company.toLowerCase().includes(search));
  const days = new Map<number | undefined, Went[]>();
  for (const went of found) {
    const day = went.line.at === undefined ? undefined : startOfDay(went.line.at);
    const those = days.get(day);
    if (those === undefined) days.set(day, [went]);
    else those.push(went);
  }
  return (
    <>
      <ListTools>
        <SearchField label={texts.find} value={typed} onChange={setTyped} />
      </ListTools>
      <SmallText said>{search === '' ? null : texts.found(found.length)}</SmallText>
      {found.length === 0 ? <Empty>{texts.noneFound}</Empty> : null}
      {[...days].map(([day, those]) => (
        <OneDay
          key={day ?? 'none'}
          personId={personId}
          title={dayTitle(day, now)}
          those={those}
          open={open}
        />
      ))}
    </>
  );
}

const withYear = (date: Date) => `${longDay(date)} ${String(date.getFullYear())}`;

function dayTitle(day: number | undefined, now: Date): string {
  if (day === undefined) return texts.noDay;
  return day === startOfDay(now) ? texts.today : withYear(new Date(day));
}

/** A day with more than this shows only its first few, so that the days before it stay in reach. */
const MOST = 12;
const FIRST = 6;

function OneDay(props: {
  readonly personId: string;
  readonly title: string;
  readonly those: readonly Went[];
  readonly open: string | undefined;
}): ReactElement {
  const { personId, title, those, open } = props;
  const [all, setAll] = useState(false);
  const shown = all || those.length <= MOST ? those : those.slice(0, FIRST);
  return (
    <RowGroup title={title} count={those.length} indent bare>
      <Rows name={title}>
        {shown.map(({ part, line }) => (
          <Row
            key={part}
            compact
            href={pageOf.sentLetter(personId, part)}
            title={line.company}
            {...endOf(line)}
            current={part === open}
          />
        ))}
      </Rows>
      <ShowAll
        isCut={shown.length < those.length}
        onPress={() => {
          setAll(true);
        }}
      >
        {texts.showAll(those.length)}
      </ShowAll>
    </RowGroup>
  );
}

function endOf({ countedAsSent, how, kind }: SentLine): { readonly end?: string } {
  if (how === 'form') return { end: texts.form };
  if (kind === undefined) return {};
  const { one } = texts.kind[kind];
  return { end: countedAsSent === true ? texts.countedEnd(one) : one };
}

function OneSent(props: {
  readonly personId: string;
  readonly line: SentLine;
  readonly person: PersonAnswer | undefined;
  readonly marks: boolean;
  readonly onMarks: (marks: boolean) => void;
}): ReactElement {
  const { personId, line, person, marks, onMarks } = props;
  const { at, company, countedAsSent, how, kind, ref, text } = line;
  const isOwn = useIsOwn(personId);
  const isForm = how === 'form';
  const mark = <MarkSwitch isOwn={isOwn} marks={marks} onMarks={onMarks} />;
  return (
    <>
      <PageTitle>
        {isForm ? texts.formOf(company) : texts.letterTo(texts.kind[kind ?? 'other'].one, company)}
      </PageTitle>
      <LetterTools>
        {text === undefined ? null : mark}
        <AppLink className="ui-button" href={`${pageOf.companies(personId)}/${ref}`}>
          {texts.allWith}
        </AppLink>
      </LetterTools>
      {isForm ? (
        <>
          <p>{at === undefined ? texts.formSentNoDay : texts.formSent(longDay(at))}</p>
          {text === undefined ? (
            <SmallText>{texts.noFormText}</SmallText>
          ) : (
            <Card title={texts.formText}>
              <LetterText>
                <PlainText text={text} marked={marks ? toldBy(person?.details) : []} />
              </LetterText>
            </Card>
          )}
        </>
      ) : (
        <>
          {countedAsSent === true ? <Note kind="warning">{texts.counted}</Note> : null}
          {how === 'not-by-the-app' ? <Note>{texts.notByTheApp}</Note> : null}
          {text === undefined ? (
            <SmallText>{texts.noText}</SmallText>
          ) : (
            <WholeLetter
              letter={{ ...line, text }}
              sentAt={at === undefined ? texts.noDay : withYear(new Date(at))}
              isCounted={countedAsSent === true}
              isOwn={isOwn}
              marks={marks}
              told={person?.details}
            />
          )}
        </>
      )}
    </>
  );
}

/**
 * A company can get the same kind of letter twice. They are numbered from the oldest, so that the address of
 * one stays the same when another goes.
 */
function withParts(sent: readonly SentLine[]): readonly Went[] {
  const times = new Map<string, number>();
  return sent
    .toReversed()
    .map((line) => {
      const part = partOf(line).slice(0, 95);
      const time = (times.get(part) ?? 0) + 1;
      times.set(part, time);
      return { part: time === 1 ? part : `${part}--${String(time)}`, line };
    })
    .toReversed();
}
