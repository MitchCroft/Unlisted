import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { PersonLine, ReplyAnswer, ReplyLine, RequestAnswer } from '@unlisted/core';
import { isOwner } from '../navigation/people.js';
import { MarkRead, canMarkRead } from '../replies/mark-read.js';
import type { Again, Loaded } from '../server/use-server.js';
import {
  capital,
  daysBetween,
  fullDay,
  howLong,
  longDay,
  pastDay,
  shortDay,
  until,
} from '../time/dates.js';
import {
  EventCards,
  EventLine,
  HistoryHead,
  Earlier,
  LifeLine,
  Note,
  PlainText,
  Segments,
  type EventLineItem,
  type KeyedEvent,
} from '../ui/index.js';
import { happenedIn, hasText, type Happened } from './events.js';
import { canAskWithoutText, mayBeAsked, unclearIn } from './meaning.js';
import { saidText } from './meaning-texts.js';
import { ShownWords, readInOf, useWords } from './reply.js';
import { texts } from './texts.js';

/** A pause that is longer than this stands in the line, so that nobody takes it for a few days. */
const LONG_PAUSE = 45;

/** What happened with one company: the newest first and in short, or everything along one line. */
export function Timeline(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** The reply whose words stand above, so they are not here a second time. */
  readonly above: string | undefined;
  readonly now: Date;
  /** The button that adds the text of a reply, if it can be added. */
  readonly addText: (reply: ReplyLine) => ReactElement | null;
  /** The link that changes a text, if it can be changed. */
  readonly changeText: (reply: ReplyLine, from: Loaded<ReplyAnswer>) => ReactElement | null;
  /** With another number, the texts are asked for once more. */
  readonly timesChanged: number;
  /** What somebody can say, or has said, that a reply means. */
  readonly meaning: (
    reply: ReplyLine,
    from: Loaded<ReplyAnswer>,
    readIn: 'app' | 'mailbox' | undefined,
    isRequestOld: boolean,
  ) => ReactElement;
  /** Asks for the request once more, until an answer has come. */
  readonly again: Again;
  /** Somebody has read a reply. */
  readonly onRead: (says?: string) => void;
}): ReactElement {
  const { person, request, above, now, addText, changeText, timesChanged, onRead } = props;
  const { again, meaning } = props;
  const unclear = unclearIn(request)?.id;
  const { damagedToRead } = request;
  /** `rest` is the same as `complete`, asked for with the button that leads to the events before. */
  const [shown, setShown] = useState<'short' | 'complete' | 'rest'>('short');
  const isComplete = shown !== 'short';
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const events = happenedIn(request, isOwner(person));

  const card = (one: Happened, day: string | undefined): KeyedEvent => {
    const { key, title, small, sign, text, reply } = one;
    const event = { key, title, small, sign, date: day };
    if (reply !== undefined) {
      if (reply.id === above) {
        const { said } = reply;
        const small =
          said === undefined ? texts.wordsAbove : `${texts.wordsAbove} ${saidText(said)}.`;
        return { ...event, small };
      }
      const opens = (isHere: boolean) => ({
        onToggle: (isOpen: boolean) => {
          if (isOpen) setOpened((before) => new Set([...before, key]));
        },
        children:
          isHere || opened.has(key) ? (
            <OpenReply
              key={timesChanged}
              person={person}
              request={request}
              again={again}
              reply={reply}
              changeText={changeText}
              meaning={meaning}
              onRead={onRead}
            />
          ) : (
            <></>
          ),
      });
      // Then the small words say why, and there is nothing to open.
      if (!hasText(reply)) {
        const add = addText(reply);
        if (reply.id === unclear && canAskWithoutText(person, reply)) {
          const { children, onToggle } = opens(add !== null);
          return {
            ...event,
            ...{ open: add !== null, onToggle },
            children: (
              <>
                {add}
                {children}
              </>
            ),
          };
        }
        const mark = canMarkRead(person, reply) ? (
          <MarkRead personId={person.id} replies={[reply.id]} readIn="mailbox" onRead={onRead} />
        ) : null;
        if (add === null && mark === null) return event;
        return {
          ...event,
          // Nobody looks for a button behind a line that says that there is nothing to read.
          open: add !== null,
          children: (
            <>
              {add}
              {mark}
            </>
          ),
        };
      }
      return { ...event, ...opens(false) };
    }
    return text === undefined ? event : { ...event, children: <PlainText text={text} /> };
  };

  const last = events.at(-1);
  /** The last reply whose text can be added stands here too, so that the button for it is in sight. */
  const withoutText = events.findLast(
    ({ reply }) => reply !== undefined && reply.id !== above && addText(reply) !== null,
  );
  const newest = events.filter((one) => one === last || one === withoutText);
  const hidden = events.length - newest.length;
  const [first] = events;
  return (
    <>
      <HistoryHead title={texts.history}>
        {events.length === 0 ? null : (
          <Segments
            question={texts.howMuch}
            value={isComplete ? 'complete' : 'short'}
            options={[
              { value: 'short', label: texts.short },
              { value: 'complete', label: texts.complete },
            ]}
            onChange={setShown}
          />
        )}
      </HistoryHead>
      {request.damagedLetters === 0 ? null : (
        <Note kind="stopped" title={texts.damaged(request.damagedLetters)}>
          <p>{texts.damagedText}</p>
        </Note>
      )}
      {request.damagedReplies === 0 ? null : (
        <Note
          kind="stopped"
          title={texts.damagedReplies(request.damagedReplies)}
          actions={
            damagedToRead.length === 0 || person.mayDo === 'view' ? undefined : (
              <MarkRead
                personId={person.id}
                replies={damagedToRead}
                readIn="mailbox"
                onRead={onRead}
              />
            )
          }
        >
          <p>{texts.damagedRepliesText(request.damagedReplies)}</p>
        </Note>
      )}
      {events.length === 0 ? <p>{texts.nothingYet}</p> : null}
      {isComplete ? (
        <EventLine
          items={lineOf(person, request, events, card, now)}
          startHere={shown === 'rest'}
        />
      ) : (
        <>
          <Life request={request} now={now} />
          {hidden === 0 ? null : (
            <Earlier
              onPress={() => {
                setShown('rest');
              }}
            >
              {texts.earlier(
                hidden,
                first?.at === undefined ? texts.noDay : pastDay(first.at, now),
              )}
            </Earlier>
          )}
          <EventCards
            events={newest.map((one) =>
              card(one, one.at === undefined ? undefined : fullDay(one.at)),
            )}
          />
        </>
      )}
    </>
  );
}

/** What a reply says, and the button that says that somebody has read it. */
function OpenReply(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  readonly again: Again;
  readonly reply: ReplyLine;
  readonly changeText: (reply: ReplyLine, from: Loaded<ReplyAnswer>) => ReactElement | null;
  readonly meaning: (
    reply: ReplyLine,
    from: Loaded<ReplyAnswer>,
    readIn: 'app' | 'mailbox' | undefined,
    isRequestOld: boolean,
  ) => ReactElement;
  readonly onRead: (says?: string) => void;
}): ReactElement {
  const { person, request, again, reply, changeText, meaning, onRead } = props;
  const words = useWords(person.id, reply, canAskWithoutText(person, reply));
  const readIn = readInOf(reply, words);
  // It can be opened long after the page was loaded. Whoever says what it means has to see first what somebody
  // else has said since, and what comes of reminders now. So the request is asked for after the answer.
  const isAsked = words.state === 'there' && words.answer.canSayMeaning !== undefined;
  const [requestBefore] = useState(request);
  const askAgain = useRef(again);
  useEffect(() => {
    askAgain.current = again;
  }, [again]);
  useEffect(() => {
    if (isAsked) void askAgain.current();
  }, [isAsked]);
  return (
    <>
      {/* The line above says why there is none. */}
      {hasText(reply) || words.state === 'failed' ? (
        <ShownWords reply={reply} from={words} />
      ) : null}
      {changeText(reply, words)}
      {meaning(reply, words, readIn, request === requestBefore)}
      {mayBeAsked(person, reply, words) ||
      readIn === undefined ||
      !canMarkRead(person, reply) ? null : (
        <MarkRead personId={person.id} replies={[reply.id]} readIn={readIn} onRead={onRead} />
      )}
    </>
  );
}

/** All of it, then today, then what comes next. */
function lineOf(
  { mayDo }: PersonLine,
  { toDo, next }: RequestAnswer,
  events: readonly Happened[],
  card: (one: Happened, day: string | undefined) => KeyedEvent,
  now: Date,
): readonly EventLineItem[] {
  const items: EventLineItem[] = [];
  let before: string | undefined;
  for (const one of events) {
    const pause = before === undefined || one.at === undefined ? 0 : daysBetween(before, one.at);
    if (pause > LONG_PAUSE) {
      items.push({ what: 'pause', key: `before ${one.key}`, says: texts.later(howLong(pause)) });
    }
    // What waits has no day of its own, and an old record can lack one.
    const day =
      one.at !== undefined ? fullDay(one.at) : one.sign === 'waits' ? undefined : texts.noDay;
    items.push({ what: 'event', ...card(one, day) });
    before = one.at ?? before;
  }
  const since = before === undefined ? 0 : daysBetween(before, now);
  const waits = mayDo === 'view' ? texts.waitsForSomebody : texts.waitsForYou;
  const waiting = since === 0 ? texts.waiting : texts.sinceThen(howLong(since));
  items.push({
    what: 'today',
    key: 'today',
    date: texts.today,
    says: toDo !== undefined ? waits : next === undefined ? texts.nothingDue : waiting,
  });
  if (next !== undefined) {
    items.push({
      what: 'next',
      key: 'next',
      sign: next.what === 'complain' ? 'complain' : 'reminder',
      date: fullDay(next.at),
      says: `${capital(until(next.at, now))}. ${capital(texts.next[next.what])}.`,
    });
  }
  return items;
}

/** From the day that the letter went to the next date, or to the answer. */
function Life(props: { readonly request: RequestAnswer; readonly now: Date }): ReactElement | null {
  const { request, now } = props;
  const { sentAt, answeredAt, remindedAt, next, status } = request;
  const isCounted = request.countedAsSent === true;
  if (sentAt === undefined) return null;
  const bucket = status.kind === 'mapped' ? status.bucket : undefined;
  if (bucket === 'closed') return null;
  const isSettled = bucket === 'they_say_resolved' && answeredAt !== undefined;
  const start = Date.parse(sentAt);
  const end = Math.max(
    start + 1,
    next !== undefined ? Date.parse(next.at) : isSettled ? Date.parse(answeredAt) : now.getTime(),
  );
  const place = (at: number) => ((at - start) / (end - start)) * 100;
  const today = Math.min(100, place(now.getTime()));
  const says =
    next !== undefined
      ? texts.nextOn(capital(until(next.at, now)), longDay(next.at), texts.next[next.what])
      : isSettled
        ? texts.answeredAfter(howLong(daysBetween(sentAt, answeredAt)))
        : (isCounted ? texts.sinceCounted : texts.sinceFirst)(howLong(daysBetween(sentAt, now)));
  return (
    <LifeLine
      says={says}
      from={(isCounted ? texts.countedOn : texts.wentOn)(shortDay(sentAt))}
      to={next !== undefined ? shortDay(next.at) : isSettled ? shortDay(answeredAt) : texts.today}
      track={{
        big: true,
        from: 0,
        to: today,
        ahead: next === undefined ? undefined : 100,
        now: next === undefined ? undefined : today,
        signs: [
          { sign: isCounted ? 'counted' : 'went', at: 0 },
          ...(answeredAt === undefined
            ? []
            : [{ sign: 'wrote', at: place(Date.parse(answeredAt)) } as const]),
          ...(remindedAt === undefined
            ? []
            : [
                {
                  sign: request.reminderCountedAsSent === true ? 'counted' : 'reminded',
                  at: place(Date.parse(remindedAt)),
                } as const,
              ]),
          ...(next === undefined
            ? []
            : [{ sign: next.what === 'complain' ? 'complain' : 'reminder', at: 100 } as const]),
        ],
      }}
    />
  );
}
