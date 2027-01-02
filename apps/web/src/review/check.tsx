import { useContext, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ROUTES,
  type LetterName,
  type LettersToCheck,
  type NamedLetter,
  type PersonAnswer,
  type PersonLine,
  type RefusedLetter,
  type RequestsAnswer,
  type Sending,
  type WaitingLetterAnswer,
  type WhyNotSend,
} from '@unlisted/core';
import { knownFromRequests } from '../dashboard/things.js';
import { asShown, partOf } from '../letters/letters.js';
import { Refused, type No } from '../letters/refused.js';
import { texts as letterTexts } from '../letters/texts.js';
import { useSentByHand } from '../letters/use-sent-by-hand.js';
import { useAccount, useAskAbout } from '../navigation/account.js';
import { WHAT_HAPPENED, isOwner, pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { RemindersWait } from '../replies/reminders-wait.js';
import { RequestPane } from '../request/request-pane.js';
import { versionOnPage } from '../server/based-on.js';
import { useFollow } from '../server/use-follow.js';
import { EACH_SECOND, useLookAgain } from '../server/use-look-again.js';
import { useAnswer, useSaving, useServer, type Again, type Loaded } from '../server/use-server.js';
import { endOfWork, useWork, type AwaitedWork, type WorkEnd } from '../server/use-work.js';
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
  SmallText,
  useNarrow,
  useSaid,
} from '../ui/index.js';
import { GoingList, GoingPane } from './going.js';
import { ByHandRows, DamagedLetters, LetterRows, NotCoveredRows, SendFoot } from './letter-list.js';
import { LetterPane } from './letter-pane.js';
import { OutcomeList, OutcomePane } from './outcome.js';
import {
  asideIn,
  canBeLeftOut,
  identityOf,
  planOf,
  rewordedIn,
  notCoveredIn,
  toCheck,
  within,
  type Aside,
  type Plan,
} from './plan.js';
import { SendQuestion } from './send-question.js';
import { StillWaits } from './still-waits.js';
import { texts } from './texts.js';
import { NotSetAside, useSetAside } from './use-set-aside.js';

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
  /** With those of which the page said already that something did not work. */
  | { readonly why: 'changed'; readonly undone: ReadonlySet<string> }
  | { readonly why: 'not-known' }
  | { readonly why: 'refused'; readonly no: No; readonly title: string };

const NONE_ASIDE: Aside = new Map();

const alsoAside = (aside: Aside, letter: WaitingLetterAnswer): Aside =>
  new Map(aside).set(partOf(letter), letter.fingerprint);

const without = (aside: Aside, letters: readonly LetterName[]): Aside => {
  const names = new Set(letters.map(partOf));
  return new Map([...aside].filter(([name]) => !names.has(name)));
};

/** What is told to the removal tool about letters. */
const TELLING: AwaitedWork = { kinds: ['act'], eachCounts: true, isSure: true };

/** What the page waits for before letters can go, unless somebody has to do something first. */
function awaitedWork(list: LettersToCheck, hasToTell: boolean): AwaitedWork | undefined {
  if (list.whyNotSend === 'folder-behind') {
    return { kinds: ['update_profile', 'prepare'], eachCounts: false, isSure: false };
  }
  // The server begins that by itself after a choice for fewer companies.
  if (list.whyNotSend === 'not-chosen') {
    return { kinds: ['prepare'], eachCounts: false, isSure: false };
  }
  return list.whyNotSend === 'still-telling' && !hasToTell ? TELLING : undefined;
}

const undoneIn = (letters: readonly WaitingLetterAnswer[]): ReadonlySet<string> =>
  new Set(letters.filter(({ didNotWork }) => didNotWork !== undefined).map(identityOf));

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

/** What "Send" is about. All of them go together only when the day has room, and the app sends them. */
function leadOf({ goes, stay }: Plan, count: number, whyNot: WhyNotSend | undefined): string {
  if (count === 1) return texts.leadOne;
  const hasMailbox = whyNot !== 'no-mailbox' && whyNot !== 'sends-by-hand';
  if (!hasMailbox || goes === 0) return texts.leadNone;
  return goes === stay.length ? texts.lead : texts.leadSome;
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
  const [aside, setAsideHere] = useState(NONE_ASIDE);
  /** What was there before the page looked again. */
  const [seen, setSeen] = useState<ReadonlySet<string>>();
  const [marks, setMarks] = useState(true);
  const [asking, setAsking] = useState<Asking>();
  const [nothing, setNothing] = useState<Nothing>();
  const [words, setWords] = useSaid();
  /** How often the page has said something, and for which list that counts. Undefined for any. */
  const [told, setTold] = useState<{ readonly times: number; readonly of?: string }>({ times: 0 });
  /** Letters that were on their way already when somebody pressed here. */
  const [others, setOthers] = useState<string>();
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
  // Nobody can answer before the folder can be read again, so the page has to go on by itself.
  const isUnreadable = ended?.folderUnreadable === true;
  const hasNoConnection = useLookAgain(
    isOn || isTelling || isUnreadable,
    again.sending,
    isOn || isTelling ? EACH_SECOND : undefined,
  );

  // A look for replies can write letters, or take some out. Then the list shows which are new.
  const isLooking = list.remindersWait && list.failedLook === undefined;
  if (isLooking && seen === undefined) setSeen(new Set(list.letters.map(identityOf)));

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
  const isAside = useMemo(() => asideIn(aside, letters), [aside, letters]);
  const isReworded = useMemo(() => rewordedIn(aside, letters), [aside, letters]);
  const plan = useMemo(() => planOf(list, isAside), [list, isAside]);
  // Another one that comes later at the same place was never set aside.
  const doneAside = (ended?.setAside ?? []).filter(
    (one) => aside.has(partOf(one)) && !letters.some((it) => partOf(it) === partOf(one)),
  );
  if (doneAside.length > 0) setAsideHere(without(aside, doneAside));

  // How many go is only true for the list that it was said about.
  const stamp = JSON.stringify([list.listVersion, list.today]);
  const said = told.of === undefined || told.of === stamp ? words : undefined;
  const say = (says: string, of?: string) => {
    setWords(says);
    setTold({ times: told.times + 1, ...(of === undefined ? {} : { of }) });
  };
  const owner = isOwner(line);
  const refused = useMemo(
    () => new Set([...(ended?.refused ?? []), ...(ended?.refusedWhenAsked ?? [])].map(identityOf)),
    [ended],
  );

  const lookAgain = async () => {
    setSeen(new Set(list.letters.map(identityOf)));
    await Promise.all([again.letters(), again.sending(), again.person()]);
  };

  /** After something was done here, so that nothing of it is new for whoever did it. */
  const reload = async () => {
    await Promise.all([again.letters(), again.sending()]);
  };
  const hasFewer = async () => {
    await Promise.all([reload(), requests.state === 'there' ? requests.again() : undefined]);
    peopleChanged();
  };
  const onSetAside = async (done?: readonly RefusedLetter[]) => {
    if (done === undefined) return reload();
    toLetters();
    await hasFewer();
    setAsideHere((before) => without(before, done));
    say(texts.saidAsideNow(done.map(({ company }) => company)));
  };
  const setAside = useSetAside(personId, onSetAside);
  /** For the button below the list, so that what comes of it is said there. */
  const setAllAside = useSetAside(personId, onSetAside);
  const byHandNow = useSentByHand({
    personId,
    onBegun: () => void reload(),
    onSent: async (one) => {
      toLetters();
      await hasFewer();
      say(letterTexts.noted(one.company));
    },
    onChanged: reload,
  });

  const hasToTell = ended !== undefined && ended.toTell.length > 0;
  const awaited = awaitedWork(list, hasToTell);
  /** How the work ended that the page waited for last. Undefined when nobody knows. */
  const [workEnd, setWorkEnd] = useState<WorkEnd>();
  const isAtWork = useWork(personId, awaited, async (end) => {
    setWorkEnd(end);
    setSeen((before) => before ?? new Set(list.letters.map(identityOf)));
    await reload();
  });
  // Whoever pressed something here is told what came of that.
  const isBusy = taking.saving || setAside.saving || setAllAside.saving || byHandNow.saving;
  const isWaiting = awaited !== undefined;
  /** How often the page had said something when it began to wait. */
  const [before, setBefore] = useState<number | undefined>(isWaiting ? told.times : undefined);
  if (isWaiting !== (before !== undefined)) {
    setBefore(isWaiting ? told.times : undefined);
    const isToldAlready = isBusy || nothing !== undefined || before !== told.times;
    if (isWaiting) setWorkEnd(undefined);
    else if (list.whyNotSend === undefined && !isToldAlready) {
      if (workEnd === 'done') say(texts.isDoneNow);
      if (workEnd === 'failed') say(texts.notAllDone);
    }
  }

  /** Sends exactly what was on the page, with the values that came with it. */
  const send = (
    { list: shown, allTheSame }: Extract<Asking, { list: LettersToCheck }>,
    aside: Aside,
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
        setNothing({ why: 'changed', undone: undoneIn(shown.letters) });
        return undefined;
      };
      // The details in the question came with another answer than the letters.
      if (consent === undefined || mailbox === undefined || version !== versionOnPage(person)) {
        return changed();
      }
      const every = toCheck(shown.letters);
      const isTwice = new Set(twice.map(partOf));
      const isOut = asideIn(aside, every);
      const stay = every.filter((letter) => !isOut.has(identityOf(letter)));
      const sent = await server.send(ROUTES.sendLetters, {
        params: { personId },
        body: {
          ...{ listVersion, basedOn: version, consent, mailbox },
          letters: [
            ...stay.map((letter) => ({
              ...asShown(letter),
              ...(isTwice.has(partOf(letter)) ? { mayArriveTwice: true } : {}),
            })),
            ...notCoveredIn(shown.letters).map(asShown),
          ],
          setAside: every.filter((letter) => isOut.has(identityOf(letter))).map(asShown),
          ...(allTheSame ? { sendAllTheSame: true } : {}),
        },
      });
      if (sent.ok) {
        const isOther = sent.answer.startedBefore === true;
        if (sent.answer.state !== 'none') {
          setWatched(sent.answer.id);
          if (isOther) setOthers(sent.answer.id);
        }
        // Another page can have chosen other letters, and nobody knows here which.
        setApproved(isOther ? undefined : stay);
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
          // It is most likely this one, and it can be one of another page.
          setApproved(undefined);
          setChosen(undefined);
          await again.sending();
          setAsking(undefined);
          return undefined;
        }
      }
      await Promise.all([again.letters(), again.sending()]);
      if (error?.reason === 'still-telling') {
        // It can be over by now, and then the page never waits for it.
        const now = await server.send(ROUTES.runs, { params: { personId } });
        setWorkEnd(now.ok ? endOfWork(now.answer.runs, TELLING) : undefined);
      }
      setAsking(undefined);
      setNothing({ why: 'refused', no: sent, title: texts.nothingSent });
      return undefined;
    });
  };

  /** What stops every send: letters for companies that are not chosen any more, or details from before. */
  const takeOut = () => {
    const isBehind = list.whyNotSend === 'folder-behind';
    const [title, done] = isBehind
      ? [texts.notPutIn, texts.isPutIn]
      : [texts.notTakenOut, texts.takenOut];
    taking.save(async () => {
      setNothing(undefined);
      const sent = await server.send(ROUTES.takeOutNotChosen, { params: { personId } });
      if (!sent.ok) {
        setNothing({ why: 'refused', no: sent, title });
        return undefined;
      }
      const run = await follow(sent.answer);
      await lookAgain();
      if (run?.state === 'done') {
        say(done);
        toLetters();
      } else {
        const no = {
          ok: false,
          failure: { kind: 'answer', status: 0, body: run },
          error: undefined,
        };
        setNothing({ why: 'refused', no: no as No, title });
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
    const next = is ? alsoAside(aside, letter) : without(aside, [letter]);
    setAsideHere(next);
    const left = planOf(list, asideIn(next, list.letters)).goes;
    say((is ? texts.saidAside : texts.saidBack)(letter.company, left), stamp);
  };

  if (shows === 'going' && isOn) {
    return (
      <>
        <Columns
          foot={null}
          said={said}
          list={
            <GoingList
              now={sending}
              approved={approved}
              isOther={others === sending.id}
              hasNoConnection={hasNoConnection}
            />
          }
          pane={paneOf(personId, texts.aboutSending, texts.toLetters, false)}
        >
          <GoingPane personId={personId} now={sending} hasNoConnection={hasNoConnection} />
        </Columns>
      </>
    );
  }

  const failed = (
    <>
      <NothingSent
        nothing={nothing}
        letters={letters}
        isAside={isAside}
        isReworded={isReworded}
        seen={seen}
        isWaiting={isWaiting}
        workEnd={workEnd}
        again={lookAgain}
      />
      <NotSetAside
        last={setAllAside.last}
        title={setAllAside.last?.letters.length === 1 ? texts.asideNotOneYet : texts.asideNot}
      />
    </>
  );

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
      <>
        <Columns
          foot={null}
          said={said}
          list={
            <>
              <OutcomeList
                personId={personId}
                ended={ended}
                isOther={others === ended.id}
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
              isOther={others === ended.id}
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
              onChanged={hasFewer}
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
      </>
    );
  }

  const found = letters.findIndex((letter) => partOf(letter) === open);
  const isGone = found < 0 && open !== undefined && open !== WHAT_HAPPENED;
  const at = Math.max(0, found);
  const letter = isGone ? undefined : letters[at];
  const byHand = (
    <>
      <ByHandRows personId={personId} letters={list.letters} />
      <NotCoveredRows personId={personId} letters={list.letters} />
    </>
  );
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

  if (letters.length === 0) {
    return (
      <>
        <Columns
          foot={null}
          said={said}
          list={
            <>
              <NoLetters list={list} line={line} requests={requests} />
              {lastTime}
              {failed}
              <DamagedLetters count={list.damaged} />
              {byHand}
            </>
          }
        />
      </>
    );
  }
  return (
    <>
      <Columns
        said={said}
        list={
          <>
            <PageTitle
              lead={
                owner
                  ? leadOf(plan, letters.length, list.whyNotSend)
                  : texts.leadHelper(line.displayName)
              }
            >
              {texts.title(letters.length)}
            </PageTitle>
            {lastTime}
            {failed}
            <RemindersWait person={line} list={list} again={again.letters} />
            <DamagedLetters count={list.damaged} />
            <LetterRows
              personId={personId}
              letters={letters}
              isAside={isAside}
              isReworded={isReworded}
              seen={seen}
              notTaken={refused}
              open={letter === undefined ? undefined : partOf(letter)}
            />
            {byHand}
          </>
        }
        foot={
          <SendFoot
            person={line}
            details={person.details}
            list={list}
            plan={plan}
            reworded={isReworded.size}
            hasToTell={hasToTell}
            isAtWork={isAtWork}
            hasFailed={workEnd === 'failed' && nothing === undefined}
            onSend={() => {
              setWords();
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
            onSetAside={() => {
              setWords();
              setAllAside.ask(plan.aside);
            }}
            isSettingAside={setAllAside.saving}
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
            isReworded={isReworded.has(identityOf(letter))}
            onAside={
              // `StillWaits` has the button for one that could not be set aside. Once "Send" is pressed,
              // it is too late to choose.
              owner &&
              !saving &&
              canBeLeftOut(letter) &&
              (letter.didNotWork !== 'set-aside' || isAside.has(identityOf(letter)))
                ? () => {
                    if (isAside.has(identityOf(letter))) putAside(letter, false);
                    else {
                      setWords();
                      setAsking({ what: 'aside', letter });
                    }
                  }
                : undefined
            }
          >
            <StillWaits
              person={line}
              letter={letter}
              isAside={isAside.has(identityOf(letter))}
              setAside={setAside}
              byHand={byHandNow}
            />
          </LetterPane>
        )}
      </Columns>
      {setAside.question}
      {setAllAside.question}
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
          plan={planOf(asking.list, asideIn(aside, asking.list.letters))}
          reworded={rewordedIn(aside, asking.list.letters).size}
          today={asking.list.today}
          notCovered={notCoveredIn(asking.list.letters).length}
          person={person}
          allTheSame={asking.allTheSame}
          busy={saving}
          onYes={() => {
            send(asking, aside, []);
          }}
          onClose={() => {
            setAsking(undefined);
            if (saving) say(texts.isOnItsWay);
          }}
        />
      ) : null}
      {asking?.what === 'twice' ? (
        <TwiceQuestion
          key={asking.at}
          asking={asking}
          others={othersAfter(asking, aside)}
          busy={saving}
          onAnswer={(letter, isYes) => {
            const yes = isYes ? [...asking.yes, letter] : asking.yes;
            const no = asking.list.letters.find((one) => partOf(one) === partOf(letter));
            const next = isYes || no === undefined ? aside : alsoAside(aside, no);
            setAsideHere(next);
            if (asking.at + 1 < asking.letters.length) {
              setAsking({ ...asking, at: asking.at + 1, yes });
            } else if (planOf(asking.list, asideIn(next, asking.list.letters)).stay.length === 0) {
              setAsking(undefined);
              say(texts.nothingSent);
            } else {
              send(asking, next, yes);
            }
          }}
          onClose={() => {
            setAsking(undefined);
            say(saving ? texts.isOnItsWay : texts.nothingSent);
          }}
        />
      ) : null}
    </>
  );
}

/** How many go as soon as the last question is answered with "Leave it out". */
function othersAfter({ at, letters, list }: Extract<Asking, { what: 'twice' }>, aside: Aside) {
  const last = letters.at(-1);
  if (last === undefined || at < letters.length - 1) return undefined;
  const it = list.letters.find((one) => partOf(one) === partOf(last));
  return planOf(list, asideIn(it === undefined ? aside : alsoAside(aside, it), list.letters)).goes;
}

/** Asks about one letter that somebody has said went. Each has a question of its own. */
function TwiceQuestion(props: {
  readonly asking: Extract<Asking, { what: 'twice' }>;
  /** Undefined while there are more questions. */
  readonly others: number | undefined;
  readonly busy: boolean;
  readonly onAnswer: (letter: NamedLetter, isYes: boolean) => void;
  readonly onClose: () => void;
}): ReactElement | null {
  const { asking, others = 0, busy, onAnswer, onClose } = props;
  const letter = asking.letters[asking.at];
  if (letter === undefined) return null;
  const its = asking.list.letters.find((one) => partOf(one) === partOf(letter));
  const isByHand = its?.didNotWork === 'mark-sent';
  const why = isByHand
    ? texts.arriveTwiceByHand
    : its?.wentAlready?.countedAsSent === true || its?.goesAgain?.countedAsSent === true
      ? texts.arriveTwiceCounted
      : texts.arriveTwiceText;
  return (
    <Question
      title={texts.arriveTwice(within(letter))}
      yes={texts.yesTwice}
      onYes={() => {
        onAnswer(letter, true);
      }}
      other={{
        label: others === 0 ? texts.noTwice : texts.noTwiceOthers(others),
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
        <b>{why(letter.company)}</b> {isByHand ? texts.ifYouSentIt : null}
      </p>
      <p>
        {texts.arriveTwiceNo} {texts.asideMeans[letter.kind](letter.company)}
      </p>
      {others === 0 ? null : <p>{texts.thenOthers(others)}</p>}
    </Question>
  );
}

function NothingSent(props: {
  readonly nothing: Nothing | undefined;
  readonly letters: readonly WaitingLetterAnswer[];
  readonly isAside: ReadonlySet<string>;
  readonly isReworded: ReadonlySet<string>;
  readonly seen: ReadonlySet<string> | undefined;
  /** The page looks by itself whether something is done. */
  readonly isWaiting: boolean;
  readonly workEnd: WorkEnd | undefined;
  readonly again: () => Promise<void>;
}): ReactElement | null {
  const { nothing, letters, isAside, isReworded, seen, isWaiting, workEnd, again } = props;
  if (nothing === undefined) return null;
  if (nothing.why === 'refused' && nothing.no.error?.reason === 'still-telling') {
    return (
      <Note kind="error" title={nothing.title}>
        <p>
          {isWaiting
            ? texts.stillNoting
            : workEnd === undefined
              ? texts.thenAgain
              : workEnd === 'failed'
                ? texts.notAllDone
                : texts.hasNoted}
        </p>
      </Note>
    );
  }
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
  const news = letters.filter((letter) => seen?.has(identityOf(letter)) === false);
  const fresh = news.filter((letter) => !isAside.has(identityOf(letter)));
  const reworded = news.filter((letter) => isReworded.has(identityOf(letter)));
  const [firstReworded] = reworded;
  const [first] = fresh;
  const undone = letters.filter(
    (letter) => letter.didNotWork !== undefined && !nothing.undone.has(identityOf(letter)),
  );
  const [firstUndone] = undone;
  return (
    <Note kind="error" title={texts.changedTitle}>
      {firstReworded === undefined ? null : (
        <p>
          {reworded.length === 1
            ? texts.changedAside(within(firstReworded))
            : texts.changedSomeAside(reworded.length)}
        </p>
      )}
      <p>
        {first === undefined
          ? firstUndone === undefined
            ? firstReworded === undefined
              ? texts.changedElse
              : texts.thenAgain
            : undone.length === 1
              ? texts.changedUndone(within(firstUndone))
              : texts.changedSomeUndone(undone.length)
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
