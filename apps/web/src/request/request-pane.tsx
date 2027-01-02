import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  ROUTES,
  isNotClear,
  type PersonLine,
  type ReplyAnswer,
  type ReplyLine,
  type RequestAnswer,
  type WhatToDo,
} from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { AddAnswer } from '../replies/add-answer.js';
import { KeepKeys } from '../replies/keep-keys.js';
import { PasteText, canChangeText, canPasteText } from '../replies/paste-text.js';
import { texts as replyTexts } from '../replies/texts.js';
import { useCatchUp } from '../server/use-catch-up.js';
import { useAnswer, type Again, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { fullDay, longDay } from '../time/dates.js';
import {
  Button,
  Buttons,
  Details,
  EventNotes,
  Facts,
  Note,
  PageTitle,
  Said,
  Section,
  SmallText,
  StatusLabel,
  useSaid,
} from '../ui/index.js';
import { hasText, meaningOf, notesIn } from './events.js';
import { Meaning, canAskWithoutText, mayBeAsked } from './meaning.js';
import { texts as meaningTexts } from './meaning-texts.js';
import { LetterNotSent } from './letter-not-sent.js';
import { OldLetter, SetAsideByMove } from './old-letter.js';
import { ReminderLeftOut } from './reminder-left-out.js';
import { ShownWords, readInOf, useWords } from './reply.js';
import { Timeline } from './timeline.js';
import { ToDoCard } from './to-do-card.js';
import { texts } from './texts.js';
import { useMeaning } from './use-meaning.js';

/** What there is to do is about their words, so they stand before it. */
const ABOUT_REPLY: ReadonlySet<WhatToDo | undefined> = new Set<WhatToDo>([
  'read-reply',
  'answer-missing',
  'fill-in-form',
  'identity',
  'details',
]);

/**
 * One request, beside a list: where it stands, what there is to do, and what happened. Give it a `key` made
 * of the request, so that nothing of one company stays when another is opened.
 */
export function RequestPane(props: {
  readonly person: PersonLine;
  /** The reference of the request, from the address. */
  readonly request: string;
  /** Its name, if the list has it already. */
  readonly company: string | undefined;
  readonly now: Date;
  /** The list beside it is older now. */
  readonly onChanged?: () => void;
  /** For a list that takes this away when it is done, so that what there is to say about it stays. */
  readonly say?: (words?: string) => void;
}): ReactElement {
  const { person, request, company, now, onChanged } = props;
  const { peopleChanged } = useAccount();
  const [said, sayHere] = useSaid();
  const say = props.say ?? sayHere;
  const loaded = useAnswer(ROUTES.request, { params: { personId: person.id, ref: request } });
  const { catchUp } = useCatchUp(loaded.state === 'there' ? loaded.again : undefined);
  // The list beside it says this too, and only this page may have asked again.
  const stands =
    loaded.state === 'there'
      ? JSON.stringify([loaded.answer.status, loaded.answer.toDo])
      : undefined;
  const stood = useRef(stands);
  useEffect(() => {
    if (stands === undefined || stands === stood.current) return;
    if (stood.current !== undefined) onChanged?.();
    stood.current = stands;
  }, [stands, onChanged]);
  if (
    loaded.state === 'failed' &&
    loaded.failure.kind === 'answer' &&
    loaded.failure.status === 404
  ) {
    return <PageTitle lead={texts.notThereText}>{texts.notThere}</PageTitle>;
  }
  return (
    <>
      <PageTitle>
        {(loaded.state === 'there' ? loaded.answer.company : company) ?? texts.request}
      </PageTitle>
      <WhenLoaded from={loaded} what={texts.what}>
        {(answer) => (
          <Whole
            person={person}
            request={answer}
            now={now}
            again={catchUp}
            onChanged={(says) => {
              say(says);
              void catchUp();
              onChanged?.();
              peopleChanged();
            }}
          />
        )}
      </WhenLoaded>
      <Said>{said}</Said>
    </>
  );
}

function Whole(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  readonly now: Date;
  /** Asks for the request once more. */
  readonly again: Again;
  /** With what there is to say about it. */
  readonly onChanged: (says?: string) => void;
}): ReactElement {
  const { person, request, now, again, onChanged } = props;
  // They are here and not beside what opens them, so that no newer answer takes the words away.
  const [isAdding, setIsAdding] = useState(false);
  const [noted, setNoted] = useState<{ readonly kind: string | undefined }>();
  const [pasting, setPasting] = useState<{
    readonly reply: ReplyLine;
    /** With the text that is there, if one is changed. */
    readonly before: ReplyAnswer | undefined;
  }>();
  /** How often a text may be another one since. The line of the reply does not say so. */
  const [timesChanged, setTimesChanged] = useState(0);
  /** The last one of which somebody said what it means. It stays above when they take that back. */
  const [about, setAbout] = useState<string>();
  const mayAdd = person.mayDo !== 'view';
  // Whoever has to act on their words needs them first.
  const replies = request.timeline.flatMap((entry) =>
    entry.kind === 'reply' ? [entry.reply] : [],
  );
  const above = ABOUT_REPLY.has(request.toDo)
    ? ((request.toDo === 'read-reply'
        ? replies.findLast(({ waitsToBeRead }) => waitsToBeRead)
        : undefined) ?? replies.at(-1))
    : ((request.toDo === 'send-by-hand' || request.toDo === 'check-letter'
        ? unclearAnswerTo(request, replies)
        : undefined) ?? (mayAdd ? spokenOf(replies, request.said?.replyId ?? about) : undefined));
  const words = useWords(person.id, above, above !== undefined && canAskWithoutText(person, above));
  const isMissing = replies.some((reply) => !hasText(reply));
  const whole = useAnswer(
    ROUTES.person,
    isMissing ? { params: { personId: person.id } } : undefined,
  );
  const chosen = whole.state === 'there' ? whole.answer.replyTexts : undefined;
  const addText = (reply: ReplyLine): ReactElement | null =>
    pasting !== undefined || !canPasteText(person, reply, chosen) ? null : (
      <Buttons>
        <Button
          onClick={() => {
            setPasting({ reply, before: undefined });
          }}
        >
          {replyTexts.addTheText}
        </Button>
      </Buttons>
    );
  const changeText = (reply: ReplyLine, from: Loaded<ReplyAnswer>): ReactElement | null =>
    pasting !== undefined ||
    from.state !== 'there' ||
    !canChangeText(person, from.answer) ? null : (
      <Button
        look="link"
        onClick={() => {
          setPasting({ reply, before: from.answer });
        }}
      >
        {replyTexts.changeTheText}
      </Button>
    );
  /** What was said about an answer is not about what is done after it. */
  const changed = (says?: string) => {
    setNoted(undefined);
    onChanged(says);
  };
  // Another reply can stand above by the time that the work for a press is over.
  const wordsNow = useRef(words);
  useEffect(() => {
    wordsNow.current = words;
  }, [words]);
  const textChanged = (says?: string) => {
    if (wordsNow.current.state !== 'loading') void wordsNow.current.again();
    setTimesChanged((times) => times + 1);
    changed(says);
  };
  const says = useMeaning(person, textChanged);
  const readIn = above && readInOf(above, words);
  const isAsked = request.toDo === 'read-reply' && mayBeAsked(person, above, words);
  const meaning = (
    reply: ReplyLine,
    from: Loaded<ReplyAnswer>,
    where: 'app' | 'mailbox' | undefined,
    isRequestOld = false,
  ): ReactElement => (
    <Meaning
      person={person}
      request={request}
      reply={reply}
      words={from}
      readIn={where}
      isRequestOld={isRequestOld}
      says={{
        ...says,
        say: (replyId, word, mark) => {
          setAbout(replyId);
          says.say(replyId, word, mark);
        },
      }}
      again={async () => {
        const [failure] = await Promise.all([
          again(),
          from.state === 'loading' ? undefined : from.again(),
        ]);
        return failure;
      }}
      onRead={changed}
    />
  );
  const openAnswer = () => {
    setNoted(undefined);
    setIsAdding(true);
  };
  return (
    <KeepKeys>
      <StatusLabel status={request.status} />
      {above === undefined ? null : (
        <Section title={texts.wroteOn(longDay(above.receivedAt))}>
          <ShownWords reply={above} from={words} />
          {changeText(above, words)}
          {above.mayBeTwice === true ? <SmallText>{texts.mayBeTwice}</SmallText> : null}
          {addText(above)}
        </Section>
      )}
      {above === undefined ? null : meaning(above, words, readIn)}
      {isAsked ? null : (
        <ToDoCard
          person={person}
          request={request}
          reply={above}
          readIn={readIn}
          onAnswer={isAdding ? undefined : openAnswer}
          again={again}
          onChanged={changed}
        />
      )}
      <OldLetter person={person} request={request} />
      <SetAsideByMove person={person} request={request} />
      <LetterNotSent person={person} request={request} />
      <ReminderLeftOut person={person} request={request} onChanged={changed} />
      {pasting === undefined ? null : (
        <PasteText
          person={person}
          reply={pasting.reply}
          before={pasting.before}
          onSaved={() => {
            setPasting(undefined);
            textChanged(replyTexts.textSaved);
          }}
          onChanged={textChanged}
          onCancel={() => {
            setPasting(undefined);
          }}
        />
      )}
      {noted === undefined ? null : (
        <Note kind="done" title={replyTexts.noted}>
          <p>
            {noted.kind === undefined
              ? replyTexts.seeTimeline
              : replyTexts.takenAs(meaningOf(noted.kind))}
          </p>
        </Note>
      )}
      {!mayAdd ? null : isAdding ? (
        <AddAnswer
          person={person}
          request={request}
          now={now}
          again={again}
          onNoted={(kind) => {
            setIsAdding(false);
            setNoted({ kind });
            onChanged();
          }}
          onCancel={() => {
            setIsAdding(false);
          }}
        />
      ) : (
        <Buttons>
          <Button onClick={openAnswer}>{texts.addAnswer}</Button>
        </Buttons>
      )}
      <Timeline
        person={person}
        request={request}
        above={above?.id}
        now={now}
        addText={addText}
        changeText={changeText}
        timesChanged={timesChanged}
        meaning={meaning}
        again={again}
        onRead={changed}
      />
      <ForExperts request={request} />
    </KeepKeys>
  );
}

/** The reply that a reminder does not speak of, although it came. The server says which day it was. */
const unclearAnswerTo = ({ waiting }: RequestAnswer, replies: readonly ReplyLine[]) => {
  const day = waiting.find((letter) => letter.answeredUnclearly)?.answeredUnclearly?.at;
  return replies.findLast((reply) => reply.receivedAt === day && isNotClear(reply));
};

const spokenOf = (replies: readonly ReplyLine[], id: string | undefined) =>
  id === undefined ? undefined : replies.find((reply) => reply.id === id);

/** The words of the removal tool, as it wrote them. They are nowhere else. */
function ForExperts({ request }: { readonly request: RequestAnswer }): ReactElement {
  const { ref, expert } = request;
  const notes = notesIn(request);
  const isAnyCounted = request.timeline.some(
    (entry) => entry.kind === 'letter' && entry.letter.countedAsSent === true,
  );
  const facts = [
    { name: texts.ref, value: ref },
    { name: texts.state, value: expert.state },
    { name: texts.law, value: expert.law },
    { name: texts.theirRef, value: expert.theirRef },
    { name: texts.bouncedTo, value: expert.bouncedTo },
  ];
  return (
    <Details summary={texts.details}>
      <Facts facts={facts.filter(({ value }) => value !== undefined)} />
      {/* With `details` it was asked to answer, and the request goes on. */}
      {request.said === undefined || request.said.meaning === 'details' ? null : (
        <SmallText>{meaningTexts.stillWaits}</SmallText>
      )}
      {notes.length === 0 ? null : (
        <Section title={texts.notes}>
          {isAnyCounted ? <SmallText>{texts.notesCounted}</SmallText> : null}
          <EventNotes
            notes={notes.map(({ at, text }) => ({
              date: at === undefined ? texts.noDay : fullDay(at),
              text,
            }))}
          />
        </Section>
      )}
    </Details>
  );
}
