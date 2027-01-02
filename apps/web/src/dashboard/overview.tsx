import { useState, type ReactElement } from 'react';
import { ROUTES, type Overview as OverviewAnswer, type PersonLine } from '@unlisted/core';
import { texts as auditTexts } from '../audit/texts.js';
import { useAccount, useAskAbout } from '../navigation/account.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { EACH_SECOND, useLookAgain } from '../server/use-look-again.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { CheckNow } from '../replies/check-now.js';
import { KeepKeys } from '../replies/keep-keys.js';
import { longDay, moment, until } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  AppLink,
  Columns,
  ListPart,
  PageTitle,
  Points,
  Said,
  Section,
  SmallText,
  useNarrow,
  useSaid,
} from '../ui/index.js';
import { OpenThing, RestPane } from './overview-pane.js';
import { texts } from './texts.js';
import { OthersWhoNeedSomething, TheRest } from './the-rest.js';
import { ThingRows } from './thing-rows.js';
import { countCompanies, knownFromOverview, thingsToDo, type Thing } from './things.js';
import { Damaged, HistoryLarge, Running, SendsByHand, SetUpNotFinished, WhyStuck } from './work.js';

/** The first page of a person: what there is to do, and how everything else stands. */
export function Overview(props: {
  readonly personId: string;
  /** What is open beside it, as the last part of the address. */
  readonly open?: string;
}): ReactElement {
  const { personId, open } = props;
  const now = useNow();
  const narrow = useNarrow();
  const [said, say] = useSaid();
  const loaded = useAnswer(ROUTES.overview, useAskAbout(personId));
  const overview = loaded.state === 'there' ? loaded.answer : undefined;
  const failed = useLookAgain(
    overview?.running !== undefined,
    loaded.state === 'there' ? loaded.again : undefined,
    // The letters are written within seconds, once the companies are known.
    overview?.running?.kind === 'prepare' ? EACH_SECOND : undefined,
  );
  const { people } = useAccount();
  const onlyLooks = people.find(({ id }) => id === personId)?.mayDo === 'view';
  const { things, ifYouLike } = thingsToDo(onlyLooks ? [] : (overview?.toDo ?? []));
  const all = [...things, ...ifYouLike];
  const first = all[0]?.open;
  // What comes first is another one as soon as something is done. So what stood here first stays, as if
  // somebody had chosen it, until they choose: a press or a text is about the company that they see.
  const [stays, setStays] = useState<string>();
  if (open !== undefined) {
    if (stays !== undefined) setStays(undefined);
  } else if (stays === undefined && first !== undefined && !narrow) setStays(first);
  const shown = open ?? stays ?? first;
  return (
    <PersonFrame
      personId={personId}
      current={pageOf.overview(personId)}
      known={overview === undefined ? undefined : knownFromOverview(overview)}
    >
      {(person) => {
        const isEmpty = overview !== undefined && countAll(overview) === 0;
        const list = (
          <>
            {/* It is there while the rest is loading, because the focus is on it. */}
            <PageTitle
              lead={
                overview === undefined ? undefined : (
                  <Lead person={person} overview={overview} things={things} now={now} />
                )
              }
            >
              {titleFor(person, overview, things)}
            </PageTitle>
            <WhenLoaded from={loaded} what={texts.what}>
              {(answer) => (
                <>
                  <WhenUpdated person={person} readAt={answer.readAt} now={now} />
                  {isEmpty || loaded.state !== 'there' ? null : (
                    <CheckNow
                      person={person}
                      overview={answer}
                      again={loaded.again}
                      now={now}
                      canFindReplies={answer.canFindReplies}
                    />
                  )}
                  <SendsByHand person={person} overview={answer} />
                  <WhyStuck person={person} overview={answer} now={now} />
                  <SetUpNotFinished person={person} stuck={answer.stuck} />
                  <Running running={answer.running} failed={failed} />
                  <HistoryLarge overview={answer} />
                  <Damaged requests={answer.damaged} replies={answer.damagedReplies} />
                  {isEmpty ? (
                    <Section title={texts.whatThen}>
                      <Points points={answer.sendsByHand ? texts.stepsByHand : texts.steps} />
                    </Section>
                  ) : (
                    <>
                      {things.length === 0 ? null : (
                        <ThingRows
                          name={texts.toDo}
                          personId={personId}
                          things={things}
                          shown={shown}
                        />
                      )}
                      {ifYouLike.length === 0 ? null : (
                        <ListPart title={texts.ifYouLike}>
                          <ThingRows personId={personId} things={ifYouLike} shown={shown} />
                        </ListPart>
                      )}
                      <TheRest
                        person={person}
                        overview={answer}
                        hasThings={all.length > 0}
                        now={now}
                      />
                    </>
                  )}
                  <OthersWhoNeedSomething personId={personId} />
                </>
              )}
            </WhenLoaded>
          </>
        );
        if (isEmpty && open === undefined && stays === undefined) return <Columns list={list} />;
        return (
          <>
            <Columns
              list={list}
              width="wide"
              pane={{
                name: texts.chosen,
                back: { href: pageOf.overview(personId), label: texts.overview },
                open: open !== undefined,
              }}
            >
              {/* A phone shows nothing here until somebody opens it, so nothing is loaded for it. What a wide
                  window had here stays, with the words in it. */}
              {narrow && open === undefined && stays === undefined ? null : shown === undefined ? (
                overview === undefined ? null : (
                  <RestPane overview={overview} />
                )
              ) : (
                <KeepKeys>
                  <OpenThing
                    key={shown}
                    person={person}
                    open={shown}
                    overview={overview}
                    things={all}
                    now={now}
                    onChanged={() => {
                      if (loaded.state === 'there') void loaded.again();
                    }}
                    say={say}
                  />
                </KeepKeys>
              )}
            </Columns>
            <Said>{said}</Said>
          </>
        );
      }}
    </PersonFrame>
  );
}

const countAll = ({ counts, unknown, damaged }: OverviewAnswer): number =>
  Object.values(counts).reduce((sum, count) => sum + count, unknown + damaged);

function titleFor(
  { mayDo, displayName }: PersonLine,
  overview: OverviewAnswer | undefined,
  things: readonly Thing[],
): string {
  if (overview === undefined) return texts.overview;
  if (countAll(overview) === 0) {
    return overview.running?.kind === 'prepare' ? texts.writing : texts.noLetters;
  }
  if (mayDo === 'view') return texts.requestsOf(displayName);
  return things.length === 0 ? texts.nothing : texts.things(things.length);
}

function Lead(props: {
  readonly person: PersonLine;
  readonly overview: OverviewAnswer;
  readonly things: readonly Thing[];
  readonly now: Date;
}): ReactElement {
  const { person, overview, things, now } = props;
  const all = countAll(overview) - overview.damaged;
  const [next] = overview.next;
  if (countAll(overview) === 0) {
    return <>{overview.running?.kind === 'prepare' ? texts.writingLead : texts.noLettersLead}</>;
  }
  if (person.mayDo === 'view') return <>{texts.onlyLook}</>;
  if (things.length > 0) return <>{texts.leadThings(countCompanies(things), all)}</>;
  return (
    <>
      {texts.leadNothing(all)}
      {next?.next === undefined ? null : (
        <> {texts.nextDate(longDay(next.next.at), until(next.next.at, now))}</>
      )}
    </>
  );
}

/** When the app last looked, what it did, and the way to the details. */
function WhenUpdated(props: {
  readonly person: PersonLine;
  readonly readAt: string | undefined;
  readonly now: Date;
}): ReactElement {
  const { person, readAt, now } = props;
  return (
    <SmallText>
      {readAt === undefined ? null : <>{texts.lastUpdated(moment(readAt, now))} </>}
      <AppLink href={pageOf.history(person.id)}>{texts.history}</AppLink>
      {isOwner(person) ? (
        <>
          {' '}
          <AppLink href={pageOf.whoDidWhat(person.id)}>{auditTexts.title}</AppLink>
        </>
      ) : null}
      {person.mayDo === 'view' ? null : (
        <>
          {' '}
          <AppLink href={pageOf.setUp(person.id)}>{texts.details}</AppLink>
        </>
      )}
    </SmallText>
  );
}
