import { useState, type ReactElement } from 'react';
import {
  MEANINGS,
  canHaveMeaning,
  isDecline,
  whatReplyNeeds,
  type CanSayMeaning,
  type MeaningWord,
  type PersonLine,
  type ReplyAnswer,
  type ReplyLine,
  type RequestAnswer,
} from '@unlisted/core';
import { minutesOf } from '../auth/refusal.js';
import { useIsOwn } from '../navigation/account.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { MarkRead, canMarkRead } from '../replies/mark-read.js';
import { useLookAgain } from '../server/use-look-again.js';
import type { Again, Loaded } from '../server/use-server.js';
import { longDay } from '../time/dates.js';
import { Button, Buttons, Card, Note, Outcome, Press, Presses, Problem } from '../ui/index.js';
import { hasText } from './events.js';
import { texts as requestTexts } from './texts.js';
import {
  answerOf,
  namesOf,
  reminderAfter,
  saidText,
  texts,
  whatItDoes,
  whatReadingDoes,
  type About,
} from './meaning-texts.js';
import type { NotAll, Pressed, SaysMeaning } from './use-meaning.js';

/** These say nothing about where a request stands, so the answer before them is still the newest. */
const isAside = ({ kind }: ReplyLine): boolean =>
  kind === 'received' || kind === 'bounced' || whatReplyNeeds(kind) === 'link';

/** The newest answer, if the app cannot tell what it means. The server has the last word about that. */
export function unclearIn({ timeline }: RequestAnswer): ReplyLine | undefined {
  const last = timeline
    .flatMap((entry) => (entry.kind === 'reply' ? [entry.reply] : []))
    .findLast((reply) => !isAside(reply));
  return last !== undefined && canHaveMeaning(last.kind) ? last : undefined;
}

/**
 * Whether the server has to be asked about this one, which has no text here. The owner can read it in their
 * mailbox and say what it means.
 */
export const canAskWithoutText = (person: PersonLine, reply: ReplyLine): boolean =>
  isOwner(person) && reply.text !== 'for-owner-only' && canHaveMeaning(reply.kind);

/** Whether somebody can be asked what this one means, or the page does not know yet. */
export const mayBeAsked = (
  person: PersonLine,
  reply: ReplyLine | undefined,
  words: Loaded<ReplyAnswer>,
): boolean =>
  reply !== undefined &&
  person.mayDo !== 'view' &&
  canHaveMeaning(reply.kind) &&
  (words.state === 'there'
    ? words.answer.canSayMeaning !== undefined
    : words.state === 'loading' && (hasText(reply) || canAskWithoutText(person, reply)));

/**
 * What an answer means that the app cannot place. With one press somebody says it, and each button has beside it
 * what it does. Once it is said, this shows who said it, and how to change it.
 */
export function Meaning(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  readonly reply: ReplyLine;
  /** From `useWords`, for the same reply. */
  readonly words: Loaded<ReplyAnswer>;
  /** Where somebody can read it. */
  readonly readIn: 'app' | 'mailbox' | undefined;
  readonly says: SaysMeaning;
  /** Asks for the request and the answer once more. */
  readonly again: Again;
  readonly onRead: (says?: string) => void;
}): ReactElement | null {
  const { person, request, reply, words, readIn, says, again, onRead } = props;
  const isOwn = useIsOwn(person.id);
  const [isChanging, setIsChanging] = useState(false);
  const pressed = says.pressed?.replyId === reply.id ? says.pressed : undefined;
  const isNotKnown = pressed?.end?.kind === 'lost' && !isShown(pressed, request);
  useLookAgain(isNotKnown, again);
  const can = words.state === 'there' ? words.answer.canSayMeaning : undefined;
  const said = request.said?.replyId === reply.id ? request.said : undefined;
  if (said === undefined && can === undefined) return null;

  const name = person.displayName;
  const about = (facts: CanSayMeaning): About => ({
    can: facts,
    request,
    check: isOwner(person) ? texts.yourCheck : texts.checkOf(name),
    mailbox: isOwn ? requestTexts.yourMailbox : requestTexts.theMailbox,
  });
  const press = (meaning: MeaningWord, { mark }: CanSayMeaning) => {
    setIsChanging(false);
    says.say(reply.id, meaning, mark);
  };
  const isSaying = (meaning: MeaningWord) =>
    pressed?.step === 'saying' && pressed.meaning === meaning;
  const label = (meaning: MeaningWord) =>
    isSaying(meaning) ? texts.noting : texts.word[meaning](isOwn ? texts.me : name);
  /** To leave a letter out is part of deciding what goes, and that is for the owner alone. */
  const isForOwner = can !== undefined && can.takesOut.length > 0 && !isOwner(person);
  const onlyOwner =
    can !== undefined && isForOwner ? (
      <p>{texts.onlyOwner(namesOf(can.takesOut), can.takesOut.length, name)}</p>
    ) : null;
  const came = (
    <>
      <Outcome>{pressed?.step === 'at-work' ? texts.seeingTo : undefined}</Outcome>
      {pressed?.end === undefined || (pressed.end.kind === 'lost' && !isNotKnown) ? null : (
        <NotAllDone person={person} meaning={pressed.meaning} end={pressed.end} />
      )}
    </>
  );
  const choices = (words: readonly MeaningWord[], facts: CanSayMeaning) =>
    words.map((meaning) => (
      <Press
        key={meaning}
        label={label(meaning)}
        does={whatItDoes(meaning, about(facts))}
        onPress={() => {
          press(meaning, facts);
        }}
      />
    ));

  if (said === undefined) {
    if (can === undefined) return null;
    const read = canMarkRead(person, reply) && readIn !== undefined && (
      <MarkRead
        personId={person.id}
        replies={[reply.id]}
        readIn={readIn}
        onRead={onRead}
        {...(isForOwner ? {} : { does: whatReadingDoes(about(can)) })}
      />
    );
    return (
      <Card look="soft" title={texts.title}>
        {onlyOwner === null ? (
          <>
            <p>
              {words.state === 'there' && words.answer.content === undefined
                ? texts.leadWithoutText(longDay(reply.receivedAt), about(can).mailbox)
                : texts.lead}
            </p>
            {came}
            <Presses name={texts.title}>
              {choices(MEANINGS, can)}
              {read}
            </Presses>
          </>
        ) : (
          <>
            {onlyOwner}
            {came}
            {read}
          </>
        )}
      </Card>
    );
  }

  const isDetails = said.meaning === 'details';
  const canWrite =
    can !== undefined &&
    isDetails &&
    !isForOwner &&
    can.noAnswerBecause === undefined &&
    !can.takesOut.some(isDecline) &&
    pressed?.step !== 'at-work';
  return (
    <Card look="outlined" title={saidText(said)}>
      {isDetails ? (
        can === undefined || (canWrite && pressed?.step === 'saying') ? null : (
          <p>{`${answerOf(about(can))} ${reminderAfter(about(can))}`}</p>
        )
      ) : (
        <p>{`${texts.notTheirWord} ${
          request.waiting.length === 0 ? texts.nothingMore : texts.noReminder
        }`}</p>
      )}
      {came}
      {onlyOwner}
      {can === undefined || isForOwner ? null : (
        <>
          <Buttons>
            {canWrite ? (
              <Button
                onClick={() => {
                  press('details', can);
                }}
              >
                {isSaying('details') ? texts.noting : texts.write}
              </Button>
            ) : null}
            {/* The same button, so that the keys stay on it, with the choices right after it. */}
            <Button
              onClick={() => {
                setIsChanging(!isChanging);
              }}
            >
              {isChanging ? texts.leave : texts.change}
            </Button>
          </Buttons>
          {isChanging ? (
            <Presses name={texts.title}>
              {choices([...MEANINGS.filter((each) => each !== said.meaning), 'not-sure'], can)}
            </Presses>
          ) : null}
        </>
      )}
    </Card>
  );
}

/** Whether the page shows by now what somebody said. Then a lost answer is no question any more. */
const isShown = ({ meaning, replyId }: Pressed, { said }: RequestAnswer): boolean =>
  meaning === 'not-sure'
    ? said === undefined
    : said?.replyId === replyId && said.meaning === meaning;

/** Why it is not noted, or what is left of it, and what to do now. */
function NotAllDone(props: {
  readonly person: PersonLine;
  readonly meaning: MeaningWord;
  readonly end: NotAll;
}): ReactElement {
  const { person, meaning, end } = props;
  const name = person.displayName;
  const owns = isOwner(person);
  if (end.kind === 'lost') {
    return (
      <Note kind="error" title={texts.notKnown}>
        <p>{texts.notKnownText}</p>
      </Note>
    );
  }
  if (end.kind === 'not-done') {
    const { run } = end;
    if (run === undefined) {
      return (
        <Note kind="error" title={texts.workNotKnown}>
          <p>{texts.workNotKnownText}</p>
        </Note>
      );
    }
    return (
      <Note kind="error" title={meaning === 'details' ? texts.noAnswerWritten : texts.letterStays}>
        {run.outcome === undefined ? null : <p>{run.outcome}</p>}
        {meaning === 'details' ? null : <p>{texts.letterStaysText(owns, name)}</p>}
      </Note>
    );
  }
  const { error, failure } = end.no;
  const reason = error?.reason ?? '';
  const isOften = reason === 'wait' || error?.statusCode === 429;
  const seconds = error?.reason === 'wait' ? error.details.seconds : undefined;
  const why = isOften
    ? texts.wait(minutesOf(seconds))
    : Object.hasOwn(texts.refused, reason)
      ? texts.refused[reason]?.(name, owns)
      : undefined;
  if (why === undefined) return <Problem failure={failure} title={texts.notNoted} />;
  return (
    <Note
      kind="error"
      title={texts.notNoted}
      {...(reason === 'open-question' && owns
        ? {
            actions: (
              <LeadsTo
                personId={person.id}
                page={pageOf.letters}
                look="plain"
                label={texts.toQuestion}
              />
            ),
          }
        : {})}
    >
      <p>{why}</p>
    </Note>
  );
}
