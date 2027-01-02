import { useEffect, type ReactElement } from 'react';
import {
  ROUTES,
  type Overview,
  type PersonLine,
  type RepliesAnswer,
  type RunAnswer,
  type Stuck,
} from '@unlisted/core';
import { isOwner } from '../navigation/people.js';
import { useCatchUp } from '../server/use-catch-up.js';
import { useLookAgain } from '../server/use-look-again.js';
import { useAnswer, type Again } from '../server/use-server.js';
import { texts as loadTexts } from '../server/texts.js';
import { moment } from '../time/dates.js';
import { Button, Details, Note, PlainList, Problem, SmallText, WithCode } from '../ui/index.js';
import { KeepKeys } from './keep-keys.js';
import { isOpen, useLook } from './look.js';
import { texts } from './texts.js';

/** With these no look can work, and the page says already what to do first. */
const CANNOT_LOOK: ReadonlySet<Stuck> = new Set<Stuck>([
  'no-details',
  'no-mailbox',
  'mailbox-refused',
  'reconnect-mailbox',
  'mailbox-not-ready',
  'on-hold',
]);

/** When Unlisted looked for replies last, what that brought, and "Check now". For the overview. */
export function CheckNow(props: {
  readonly person: PersonLine;
  readonly overview: Pick<Overview, 'running' | 'stuck' | 'sendsByHand'>;
  /** Asks for the overview once more. */
  readonly again: Again;
  readonly now: Date;
  /** Without it, nothing is said of a look as long as none is on or has failed. */
  readonly canFindReplies?: boolean;
}): ReactElement {
  const { person, overview, again, now, canFindReplies = true } = props;
  const { running, stuck } = overview;
  const loaded = useAnswer(ROUTES.replies, {
    params: { personId: person.id },
    query: { show: 'to-read' },
  });
  const replies = loaded.state === 'there' ? loaded.answer : undefined;
  const askReplies = loaded.state === 'there' ? loaded.again : undefined;
  const look = replies?.look;
  const isOn = look !== undefined && isOpen(look);
  // Somebody else can have asked for one, and the overview hears of it first.
  const heard = running?.kind === 'read_replies' ? running.id : undefined;
  const isNews = heard !== undefined && heard !== look?.id;
  const { isBehind, catchUp } = useCatchUp(askReplies);
  const { catchUp: catchUpOverview } = useCatchUp(again);
  const { button, refused } = useLook(person, heard ?? look?.id, () =>
    Promise.all([catchUpOverview(), catchUp()]),
  );
  const isThere = askReplies !== undefined;
  useEffect(() => {
    if (isNews && isThere) void catchUp();
  }, [isNews, isThere, catchUp]);
  useLookAgain(isOn, askReplies);
  const isUnheard = isOn && running === undefined;
  useEffect(() => {
    if (isUnheard) void catchUpOverview();
  }, [isUnheard, catchUpOverview]);
  // What the look brought stands all over the page.
  const over = look === undefined || isOn ? undefined : look.id;
  useEffect(() => {
    if (over !== undefined && over === heard) void again();
  }, [over, heard, again]);

  const cannotLook = overview.sendsByHand || (stuck !== undefined && CANNOT_LOOK.has(stuck));
  const isExplained = cannotLook || stuck === 'mailbox-stops-reading';
  const mayLook = person.mayDo !== 'view' && person.setUp === 'none' && !cannotLook;
  /** It is not known yet, or the page says already that a look is on. */
  const isQuiet = replies === undefined || isNews || isOn || isBehind;
  const hasFailed = !isQuiet && look?.state === 'failed' && !isExplained;
  const line = () => {
    if (isOn && running === undefined) return texts.looking;
    if (isOn && running?.id !== look.id) return texts.comesNext;
    // While a look is on, the page says that it is, and whether it could ask.
    if (isBehind && heard === undefined) return texts.notAsked;
    return isQuiet || hasFailed || !canFindReplies ? null : lineOf(look, now);
  };
  return (
    <KeepKeys>
      {loaded.state === 'failed' ? (
        <Problem
          failure={loaded.failure}
          title={loadTexts.couldNotLoad(texts.lastOne)}
          actions={<Button onClick={() => void loaded.again()}>{loadTexts.tryAgain}</Button>}
        />
      ) : null}
      <SmallText>
        {/* Only what is put into a place that is there already is read out. */}
        <span role="status">{line()}</span>{' '}
        {isQuiet || hasFailed || !mayLook || !canFindReplies ? null : button('link')}
      </SmallText>
      {hasFailed ? <LookFailed look={look} button={mayLook ? button('plain') : undefined} /> : null}
      {refused}
      {isQuiet ? null : <UnclearMail person={person} replies={replies} now={now} />}
    </KeepKeys>
  );
}

function lineOf(look: RunAnswer | undefined, now: Date): string {
  if (look === undefined) return texts.noLook;
  const outcome = look.state === 'failed' ? texts.didNotWork : look.outcome;
  return [texts.lastLook(moment(look.at, now)), ...(outcome === undefined ? [] : [outcome])].join(
    ' ',
  );
}

function LookFailed(props: {
  readonly look: RunAnswer;
  readonly button: ReactElement | undefined;
}): ReactElement {
  const { look, button } = props;
  const { outcome = texts.didNotWork, problemCode } = look;
  return (
    <Note kind="stopped" title={texts.failed} actions={button}>
      <p>
        {problemCode === undefined ? outcome : <WithCode sentence={outcome} code={problemCode} />}
      </p>
    </Note>
  );
}

/** Mail that the last look found and could not place. A stranger chose the subjects, so they are only words. */
function UnclearMail(props: {
  readonly person: PersonLine;
  readonly replies: RepliesAnswer;
  readonly now: Date;
}): ReactElement | null {
  const { person, replies, now } = props;
  const { look, unclearMail } = replies;
  const { count, subjects = [] } = unclearMail;
  if (count === 0) return null;
  const more = count - subjects.length;
  return (
    <Details summary={texts.unclear(count)}>
      <p>
        {/* After a look that failed, this is of one before, and nobody knows of when. */}
        {look?.state === 'done' ? `${texts.unclearFound(count, moment(look.at, now))} ` : null}
        {texts.unclearText(count)}
      </p>
      {!isOwner(person) ? (
        <p>{texts.onlyOwnerSees(person.displayName)}</p>
      ) : subjects.length === 0 ? (
        <p>{texts.subjectsGone(count)}</p>
      ) : (
        <>
          <PlainList
            points={subjects.map((subject) => (subject.trim() === '' ? texts.noSubject : subject))}
          />
          {more > 0 ? <p>{texts.more(more)}</p> : null}
        </>
      )}
    </Details>
  );
}
