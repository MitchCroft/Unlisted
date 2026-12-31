import { useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ROUTES,
  type LetterName,
  type LettersToCheck,
  type NamedLetter,
  type PersonAnswer,
  type PersonLine,
  type RequestsAnswer,
  type Sending,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import { knownFromRequests } from '../dashboard/things.js';
import { asShown, partOf } from '../letters/letters.js';
import { Refused, type No } from '../letters/refused.js';
import { texts as letterTexts } from '../letters/texts.js';
import { useAccount, useAskAbout } from '../navigation/account.js';
import { WHAT_HAPPENED, isOwner, pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { RequestPane } from '../request/request-pane.js';
import { versionOnPage } from '../server/based-on.js';
import { useFollow } from '../server/use-follow.js';
import { EACH_SECOND, useLookAgain } from '../server/use-look-again.js';
import { useAnswer, useSaving, useServer, type Again, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { longDay, startOfDay } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  AppLink,
  Button,
  Columns,
  Note,
  OpenPage,
  PageTitle,
  Question,
  Said,
  SmallText,
  useNarrow,
} from '../ui/index.js';
import { GoingList, GoingPane } from './going.js';
import { ByHandRows, DamagedLetters, LetterRows, SendFoot } from './letter-list.js';
import { LetterPane } from './letter-pane.js';
import { OutcomeList, OutcomePane } from './outcome.js';
import { identityOf, planOf, toCheck, within } from './plan.js';
import { SendQuestion } from './send-question.js';
import { texts } from './texts.js';

/** What the page asks before it does something. */
type Asking =
  | { readonly what: 'aside'; readonly letter: WaitingLetterAnswer }
  | {
      readonly what: 'send';
      /** The letters as they were when the question came up. Only these are approved. */
      readonly list: LettersToCheck;
      readonly allTheSame: boolean;
    }
  | {
      readonly what: 'twice';
      readonly list: LettersToCheck;
      readonly allTheSame: boolean;
      readonly letters: readonly NamedLetter[];
      readonly at: number;
      /** Those with a yes. It is for this press, and nothing keeps it. */
      readonly yes: readonly LetterName[];
    };

/** Why the last press sent nothing. */
type Nothing =
  | { readonly why: 'changed' }
  | { readonly why: 'not-known' }
  | { readonly why: 'refused'; readonly no: No; readonly title: string };

const EMPTY: ReadonlySet<string> = new Set();

/**
 * Check the letters that wait, send them with one press, and see what came of each. One page, because the
 * same letters are in all three, and nothing is sent that was not on it.
 */
export function CheckLetters(props: {
  readonly personId: string;
  /** A letter, or `WHAT_HAPPENED`, that is open beside the list. */
  readonly open?: string;
}): ReactElement {
  const { personId } = props;
  const asks = useAskAbout(personId);
  const letters = useAnswer(ROUTES.letters, asks);
  const sending = useAnswer(ROUTES.sending, asks);
  const person = useAnswer(ROUTES.person, asks);
  const requests = useAnswer(ROUTES.requests, asks);
  const all = together(letters, sending, person);
  const lines = requests.state === 'there' ? requests.answer.requests : undefined;
  const now = sending.state === 'there' ? sending.answer : undefined;
  const isOn = now?.state === 'waiting' || now?.state === 'running';
  const list = letters.state === 'there' ? letters.answer : undefined;
  const count = list && toCheck(list.letters).length;
  return (
    <PersonFrame
      personId={personId}
      current={pageOf.letters(personId)}
      known={{
        ...(lines === undefined ? {} : knownFromRequests(lines)),
        ...(isOn
          ? {
              letters: {
                count: texts.menuGoing(now.went.length, now.of),
                badge: texts.menuBadge(now.went.length, now.of),
              },
            }
          : count === undefined || count === 0
            ? {}
            : { letters: { count: texts.menuLetters(count), badge: String(count) } }),
      }}
    >
      {(line) =>
        all.state === 'there' ? (
          <Whole
            {...props}
            line={line}
            list={all.answer.list}
            sending={all.answer.sending}
            person={all.answer.person}
            requests={requests}
            again={{
              letters: againOf(letters),
              sending: againOf(sending),
              person: againOf(person),
            }}
          />
        ) : (
          <Columns
            foot={null}
            list={
              <>
                <PageTitle>{texts.tab}</PageTitle>
                <WhenLoaded from={all} what={texts.what}>
                  {() => null}
                </WhenLoaded>
              </>
            }
            pane={paneOf(personId, texts.letter, texts.toLetters, false)}
          />
        )
      }
    </PersonFrame>
  );
}

const paneOf = (personId: string, name: string, label: string, open: boolean) => ({
  name,
  back: { href: pageOf.letters(personId), label },
  open,
});

const againOf = (loaded: Loaded<unknown>): Again =>
  loaded.state === 'loading' ? () => Promise.resolve(undefined) : loaded.again;

interface Everything {
  readonly list: LettersToCheck;
  readonly sending: Sending;
  readonly person: PersonAnswer;
}

/** The page needs all three, so that it never shows letters without what came of the last ones. */
function together(
  letters: Loaded<LettersToCheck>,
  sending: Loaded<Sending>,
  person: Loaded<PersonAnswer>,
): Loaded<Everything> {
  for (const one of [letters, sending, person]) {
    if (one.state === 'failed') return one;
  }
  if (letters.state !== 'there' || sending.state !== 'there' || person.state !== 'there') {
    return { state: 'loading' };
  }
  const answer = { list: letters.answer, sending: sending.answer, person: person.answer };
  return { state: 'there', answer, again: letters.again };
}

function Whole(props: {
  readonly personId: string;
  readonly open?: string;
  readonly line: PersonLine;
  readonly list: LettersToCheck;
  readonly sending: Sending;
  readonly person: PersonAnswer;
  readonly requests: Loaded<RequestsAnswer>;
  readonly again: {
    readonly letters: Again;
    readonly sending: Again;
    readonly person: Again;
  };
}): ReactElement {
  const { personId, open, line, list, sending, person, requests, again } = props;
  const server = useServer();
  const follow = useFollow(personId);
  const openPage = useContext(OpenPage);
  const narrow = useNarrow();
  const now = useNow();
  const { peopleChanged } = useAccount();
  const { saving, save } = useSaving();
  const taking = useSaving();
  const [isAside, setIsAside] = useState(EMPTY);
  /** What was there before the page looked again. */
  const [seen, setSeen] = useState<ReadonlySet<string>>();
  const [marks, setMarks] = useState(true);
  const [asking, setAsking] = useState<Asking>();
  const [nothing, setNothing] = useState<Nothing>();
  const [said, setSaid] = useState<string>();
  /** The send that this page has seen going. Its end is shown at once. */
  const [watched, setWatched] = useState<string>();
  const [approved, setApproved] = useState<readonly NamedLetter[]>();
  const [chosen, setChosen] = useState<'letters' | 'outcome'>();

  const isOn = sending.state === 'waiting' || sending.state === 'running';
  if (isOn && watched !== sending.id) setWatched(sending.id);
  const ended = sending.state === 'ended' ? sending : undefined;
  const hasQuestion = ended !== undefined && ended.open.length + ended.toTell.length > 0;
  const shows = isOn
    ? 'going'
    : ended !== undefined &&
        (chosen ?? (hasQuestion || watched === ended.id ? 'outcome' : 'letters')) === 'outcome'
      ? 'outcome'
      : 'letters';

  const isTelling = ended !== undefined && ended.toTell.length > 0 && !ended.canCloseAnyway;
  const hasNoConnection = useLookAgain(isOn || isTelling, again.sending, EACH_SECOND);

  // What waits is something else after a send has ended, or once somebody has said what became of a letter.
  const stand =
    ended === undefined
      ? sending.state
      : JSON.stringify([ended.id, ended.open.length, ended.toTell.length, ended.stillWait.length]);
  const stoodAt = useRef(stand);
  useEffect(() => {
    if (stoodAt.current === stand) return;
    stoodAt.current = stand;
    if (ended === undefined) return;
    void again.letters();
    if (requests.state === 'there') void requests.again();
    peopleChanged();
  });

  // The page stays, and the button that was pressed is gone. So the keys go on from the new title.
  // The same goes for the title that was there while the letters were loading.
  const showed = useRef<typeof shows>(undefined);
  useEffect(() => {
    if (showed.current === shows) return;
    const isFirst = showed.current === undefined;
    showed.current = shows;
    if (!isFirst && shows === 'outcome' && narrow && chosen === undefined) {
      openPage?.(pageOf.letter(personId, WHAT_HAPPENED));
      return;
    }
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const title = [...document.querySelectorAll<HTMLElement>('main .ui-title > [tabindex="-1"]')];
    title.find((one) => one.closest('[hidden]') === null)?.focus();
  });

  const letters = useMemo(() => toCheck(list.letters), [list]);
  const plan = useMemo(() => planOf(list, isAside), [list, isAside]);
  const owner = isOwner(line);
  const email = person.details?.email;
  const refused = useMemo(
    () => new Set([...(ended?.refused ?? []), ...(ended?.refusedWhenAsked ?? [])].map(identityOf)),
    [ended],
  );

  const lookAgain = async () => {
    setSeen(new Set(list.letters.map(identityOf)));
    await Promise.all([again.letters(), again.sending(), again.person()]);
  };

  /** Sends exactly what was on the page, with the values that came with it. */
  const send = (
    { list: shown, allTheSame }: Extract<Asking, { list: LettersToCheck }>,
    aside: ReadonlySet<string>,
    twice: readonly LetterName[],
  ) => {
    save(async () => {
      setNothing(undefined);
      const { listVersion, consent, mailbox } = shown;
      const before = sending.state === 'none' ? undefined : sending.id;
      const version = versionOnPage(shown);
      const changed = async () => {
        await lookAgain();
        setAsking(undefined);
        setNothing({ why: 'changed' });
        return undefined;
      };
      // The details in the question came with another answer than the letters.
      if (consent === undefined || mailbox === undefined || version !== versionOnPage(person)) {
        return changed();
      }
      const every = toCheck(shown.letters);
      const isTwice = new Set(twice.map(partOf));
      const stay = every.filter((letter) => !aside.has(identityOf(letter)));
      const sent = await server.send(ROUTES.sendLetters, {
        params: { personId },
        body: {
          ...{ listVersion, basedOn: version, consent, mailbox },
          letters: stay.map((letter) => ({
            ...asShown(letter),
            ...(isTwice.has(partOf(letter)) ? { mayArriveTwice: true } : {}),
          })),
          setAside: every.filter((letter) => aside.has(identityOf(letter))).map(asShown),
          ...(allTheSame ? { sendAllTheSame: true } : {}),
        },
      });
      if (sent.ok) {
        if (sent.answer.state !== 'none') setWatched(sent.answer.id);
        setApproved(stay);
        setSeen(undefined);
        setChosen(undefined);
        await again.sending();
        setAsking(undefined);
        if (open !== undefined) openPage?.(pageOf.letters(personId));
        return undefined;
      }
      const { error } = sent;
      if (error?.reason === 'letters-changed') return changed();
      if (error?.reason === 'may-arrive-twice') {
        const { letters: which } = error.details;
        setAsking({ what: 'twice', list: shown, allTheSame, letters: which, at: 0, yes: twice });
        return undefined;
      }
      // Only the answer may have got lost, so the server says whether another send is there now.
      if (error === undefined || error.statusCode >= 500) {
        const is = await server.send(ROUTES.sending, { params: { personId } });
        if (!is.ok) {
          setAsking(undefined);
          setNothing({ why: 'not-known' });
          return undefined;
        }
        if (is.answer.state !== 'none' && is.answer.id !== before) {
          setWatched(is.answer.id);
          setApproved(stay);
          setChosen(undefined);
          await again.sending();
          setAsking(undefined);
          return undefined;
        }
      }
      await Promise.all([again.letters(), again.sending()]);
      setAsking(undefined);
      setNothing({ why: 'refused', no: sent, title: texts.nothingSent });
      return undefined;
    });
  };

  const takeOut = () => {
    taking.save(async () => {
      setNothing(undefined);
      const sent = await server.send(ROUTES.takeOutNotChosen, { params: { personId } });
      if (!sent.ok) {
        setNothing({ why: 'refused', no: sent, title: texts.notTakenOut });
        return undefined;
      }
      const run = await follow(sent.answer);
      await lookAgain();
      if (run?.state === 'done') {
        setSaid(texts.takenOut);
        toLetters();
      } else {
        const no = {
          ok: false,
          failure: { kind: 'answer', status: 0, body: run },
          error: undefined,
        };
        setNothing({ why: 'refused', no: no as No, title: texts.notTakenOut });
      }
      return undefined;
    });
  };

  const toLetters = (letter?: NamedLetter) => {
    setChosen('letters');
    openPage?.(
      letter === undefined ? pageOf.letters(personId) : pageOf.letter(personId, partOf(letter)),
    );
  };

  const putAside = (letter: WaitingLetterAnswer, is: boolean) => {
    const next = new Set(isAside);
    if (is) next.add(identityOf(letter));
    else next.delete(identityOf(letter));
    setIsAside(next);
    const left = planOf(list, next).goes;
    setSaid((is ? texts.saidAside : texts.saidBack)(letter.company, left));
  };

  if (shows === 'going' && isOn) {
    return (
      <Columns
        foot={null}
        list={<GoingList now={sending} approved={approved} hasNoConnection={hasNoConnection} />}
        pane={paneOf(personId, texts.aboutSending, texts.toLetters, false)}
      >
        <GoingPane personId={personId} now={sending} />
      </Columns>
    );
  }

  const failed = <NothingSent nothing={nothing} letters={letters} seen={seen} again={lookAgain} />;

  if (shows === 'outcome' && ended !== undefined) {
    const letter = [
      ...ended.open,
      ...ended.toTell,
      ...ended.notDelivered,
      ...ended.refused,
      ...ended.refusedWhenAsked,
      ...ended.stillWait,
      ...ended.went,
      ...ended.setAside,
    ].find((one) => partOf(one) === open);
    return (
      <Columns
        foot={null}
        list={
          <>
            <OutcomeList
              personId={personId}
              ended={ended}
              email={email}
              open={letter === undefined ? undefined : open}
              now={now}
            />
            {failed}
          </>
        }
        pane={paneOf(personId, texts.whatHappened, texts.each, open !== undefined)}
      >
        {letter === undefined ? (
          <OutcomePane
            person={line}
            ended={ended}
            list={list}
            requests={requests.state === 'there' ? requests.answer.requests : undefined}
            now={now}
            onLetters={toLetters}
            onAllTheSame={() => {
              toLetters();
              setAsking({ what: 'send', list, allTheSame: true });
            }}
            onTakeOut={takeOut}
            isTakingOut={taking.saving}
            again={again.sending}
          />
        ) : (
          <RequestPane
            key={open}
            person={line}
            request={letter.ref}
            company={letter.company}
            now={now}
            onChanged={() => void again.letters()}
          />
        )}
      </Columns>
    );
  }

  const found = letters.findIndex((letter) => partOf(letter) === open);
  const isGone = found < 0 && open !== undefined && open !== WHAT_HAPPENED;
  const at = Math.max(0, found);
  const letter = isGone ? undefined : letters[at];
  const byHand = <ByHandRows personId={personId} letters={list.letters} />;
  const lastTime =
    ended === undefined ? null : (
      <SmallText>
        <Button
          look="link"
          onClick={() => {
            setChosen('outcome');
            openPage?.(narrow ? pageOf.letter(personId, WHAT_HAPPENED) : pageOf.letters(personId));
          }}
        >
          {texts.lastTime}
        </Button>
      </SmallText>
    );
  const message = <Said>{said}</Said>;

  if (letters.length === 0) {
    return (
      <Columns
        foot={null}
        list={
          <>
            <NoLetters list={list} line={line} requests={requests} />
            {lastTime}
            {failed}
            <DamagedLetters count={list.damaged} />
            {byHand}
            {message}
          </>
        }
      />
    );
  }
  return (
    <>
      <Columns
        list={
          <>
            <PageTitle lead={owner ? texts.lead : texts.leadHelper(line.displayName)}>
              {texts.title(letters.length)}
            </PageTitle>
            {lastTime}
            {failed}
            <DamagedLetters count={list.damaged} />
            <LetterRows
              personId={personId}
              letters={letters}
              isAside={isAside}
              seen={seen}
              notTaken={refused}
              open={letter === undefined ? undefined : partOf(letter)}
            />
            {byHand}
            {message}
          </>
        }
        foot={
          <SendFoot
            person={line}
            details={person.details}
            list={list}
            plan={plan}
            onSend={() => {
              setNothing(undefined);
              setAsking({ what: 'send', list, allTheSame: false });
            }}
            onSee={() => {
              setChosen('outcome');
              void lookAgain();
              if (narrow) openPage?.(pageOf.letter(personId, WHAT_HAPPENED));
            }}
            onTakeOut={takeOut}
            isTakingOut={taking.saving}
          />
        }
        pane={paneOf(
          personId,
          texts.letter,
          texts.toLetters,
          open !== undefined && open !== WHAT_HAPPENED,
        )}
      >
        {letter === undefined ? (
          <PageTitle lead={letterTexts.goneText}>{letterTexts.gone}</PageTitle>
        ) : (
          <LetterPane
            letter={letter}
            person={person}
            at={at}
            count={letters.length}
            onStep={(step) => {
              const next = letters[step];
              if (next !== undefined) openPage?.(pageOf.letter(personId, partOf(next)));
            }}
            marks={marks}
            onMarks={setMarks}
            isAside={isAside.has(identityOf(letter))}
            onAside={
              owner
                ? () => {
                    if (isAside.has(identityOf(letter))) putAside(letter, false);
                    else setAsking({ what: 'aside', letter });
                  }
                : undefined
            }
          />
        )}
      </Columns>
      {asking?.what === 'aside' ? (
        <Question
          title={texts.asideTitle(within(asking.letter))}
          yes={texts.yesAside}
          onYes={() => {
            putAside(asking.letter, true);
            setAsking(undefined);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          <p>{texts.asideMeans[asking.letter.kind](asking.letter.company)}</p>
          <p>{texts.notFinal}</p>
        </Question>
      ) : null}
      {asking?.what === 'send' ? (
        <SendQuestion
          plan={planOf(asking.list, isAside)}
          today={asking.list.today}
          person={person}
          allTheSame={asking.allTheSame}
          busy={saving}
          onYes={() => {
            send(asking, isAside, []);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        />
      ) : null}
      {asking?.what === 'twice' ? (
        <TwiceQuestion
          key={asking.at}
          asking={asking}
          busy={saving}
          onAnswer={(letter, isYes) => {
            const yes = isYes ? [...asking.yes, letter] : asking.yes;
            const no = asking.list.letters.find((one) => partOf(one) === partOf(letter));
            const aside =
              isYes || no === undefined ? isAside : new Set([...isAside, identityOf(no)]);
            setIsAside(aside);
            if (asking.at + 1 < asking.letters.length) {
              setAsking({ ...asking, at: asking.at + 1, yes });
            } else if (planOf(asking.list, aside).stay.length === 0) {
              setAsking(undefined);
              setSaid(texts.nothingSent);
            } else {
              send(asking, aside, yes);
            }
          }}
          onClose={() => {
            setAsking(undefined);
            setSaid(texts.nothingSent);
          }}
        />
      ) : null}
    </>
  );
}

/** Asks about one letter that somebody has said went. Each has a question of its own. */
function TwiceQuestion(props: {
  readonly asking: Extract<Asking, { what: 'twice' }>;
  readonly busy: boolean;
  readonly onAnswer: (letter: NamedLetter, isYes: boolean) => void;
  readonly onClose: () => void;
}): ReactElement | null {
  const { asking, busy, onAnswer, onClose } = props;
  const letter = asking.letters[asking.at];
  if (letter === undefined) return null;
  return (
    <Question
      title={texts.arriveTwice(within(letter))}
      yes={texts.yesTwice}
      onYes={() => {
        onAnswer(letter, true);
      }}
      other={{
        label: texts.noTwice,
        onPress: () => {
          onAnswer(letter, false);
        },
      }}
      busy={busy}
      onClose={onClose}
    >
      {asking.letters.length === 1 ? null : (
        <p>{texts.ofSeveral(asking.at + 1, asking.letters.length)}</p>
      )}
      <p>
        <b>{texts.arriveTwiceText(letter.company)}</b>
      </p>
      <p>
        {texts.arriveTwiceNo} {texts.asideMeans[letter.kind](letter.company)}
      </p>
    </Question>
  );
}

function NothingSent(props: {
  readonly nothing: Nothing | undefined;
  readonly letters: readonly WaitingLetterAnswer[];
  readonly seen: ReadonlySet<string> | undefined;
  readonly again: () => Promise<void>;
}): ReactElement | null {
  const { nothing, letters, seen, again } = props;
  if (nothing === undefined) return null;
  if (nothing.why === 'refused') return <Refused no={nothing.no} title={nothing.title} />;
  if (nothing.why === 'not-known') {
    return (
      <Note
        kind="error"
        title={texts.notKnownSent}
        actions={<Button onClick={() => void again()}>{texts.loadAgain}</Button>}
      >
        <p>{texts.notKnownSentText}</p>
      </Note>
    );
  }
  const fresh = letters.filter((letter) => seen?.has(identityOf(letter)) === false);
  const [first] = fresh;
  return (
    <Note kind="error" title={texts.changedTitle}>
      <p>
        {first === undefined
          ? texts.changedElse
          : fresh.length === 1
            ? texts.changedOne(within(first))
            : texts.changedSome(fresh.length)}
      </p>
    </Note>
  );
}

/** Nothing waits: why, and when the next letters are written. */
function NoLetters(props: {
  readonly list: LettersToCheck;
  readonly line: PersonLine;
  readonly requests: Loaded<RequestsAnswer>;
}): ReactElement {
  const { list, line, requests } = props;
  if (!list.hasLetters) {
    return (
      <>
        <PageTitle lead={texts.noLettersLead}>{texts.noLetters}</PageTitle>
        {line.mayDo === 'view' ? null : (
          <p>
            {texts.noLettersWrong} <AppLink href={pageOf.setUp(line.id)}>{texts.toDetails}</AppLink>
          </p>
        )}
      </>
    );
  }
  const due = (requests.state === 'there' ? requests.answer.requests : [])
    .flatMap(({ next }) => (next === undefined || next.what === 'complain' ? [] : [next]))
    .sort((a, b) => startOfDay(a.at) - startOfDay(b.at));
  const [soonest] = due;
  const same = due.filter(
    ({ at, what }) => what === soonest?.what && startOfDay(at) === startOfDay(soonest.at),
  );
  const words = soonest?.what === 'final-notice' ? texts.finalNotices : texts.reminders;
  return (
    <PageTitle
      lead={
        soonest === undefined
          ? texts.noneLead
          : `${texts.noneLead} ${texts.noneNext(longDay(soonest.at), words(same.length))}`
      }
    >
      {texts.none}
    </PageTitle>
  );
}
