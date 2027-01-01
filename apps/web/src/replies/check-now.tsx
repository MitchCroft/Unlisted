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
import { useLookAgain } from '../server/use-look-again.js';
import { useAnswer, type Again } from '../server/use-server.js';
import { moment } from '../time/dates.js';
import { Details, Note, PlainList, SmallText, WithCode } from '../ui/index.js';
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
  readonly overview: Pick<Overview, 'running' | 'stuck'>;
  /** Asks for the overview once more. */
  readonly again: Again;
  readonly now: Date;
}): ReactElement {
  const { person, overview, again, now } = props;
  const { running, stuck } = overview;
  const loaded = useAnswer(ROUTES.replies, {
    params: { personId: person.id },
    query: { show: 'to-read' },
  });
  const replies = loaded.state === 'there' ? loaded.answer : undefined;
  const askReplies = loaded.state === 'there' ? loaded.again : undefined;
  const { button, refused } = useLook(person, () => Promise.all([again(), askReplies?.()]));

  const look = replies?.look;
  const isOn = look !== undefined && isOpen(look);
  // Somebody else can have asked for one, and the overview hears of it first.
  const isNews = running?.kind === 'read_replies' && running.id !== look?.id;
  useEffect(() => {
    if (isNews) void askReplies?.();
  }, [isNews, askReplies]);
  useLookAgain(isOn, askReplies);
  // What the look brought stands all over the page.
  const over = look === undefined || isOn ? undefined : look.id;
  const shownAs = running?.kind === 'read_replies' ? running.id : undefined;
  useEffect(() => {
    if (over !== undefined && over === shownAs) void again();
  }, [over, shownAs, again]);

  const isExplained =
    stuck !== undefined && (CANNOT_LOOK.has(stuck) || stuck === 'mailbox-stops-reading');
  const mayLook =
    person.mayDo !== 'view' &&
    person.setUp === 'none' &&
    !(stuck !== undefined && CANNOT_LOOK.has(stuck));
  /** It is not known yet, or the page says already that a look is on. */
  const isQuiet = replies === undefined || isNews || isOn;
  const waits = isOn && running?.id !== look.id;
  const hasFailed = !isQuiet && look?.state === 'failed' && !isExplained;
  return (
    <KeepKeys>
      <SmallText>
        {/* Only what is put into a place that is there already is read out. */}
        <span role="status">
          {waits ? texts.comesNext : isQuiet || hasFailed ? null : lineOf(look, now)}
        </span>{' '}
        {isQuiet || hasFailed || !mayLook ? null : button('link')}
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
