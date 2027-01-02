import { useState, type ReactElement } from 'react';
import { ROUTES, type NamedLetter, type PersonLine, type SendingEnded } from '@unlisted/core';
import { nameOnly, partOf } from '../letters/letters.js';
import { Refused, type No } from '../letters/refused.js';
import { isOwner } from '../navigation/people.js';
import type { Sent } from '../server/send.js';
import { useSaving, useServer, type Again } from '../server/use-server.js';
import { moment } from '../time/dates.js';
import { Button, Buttons, Card, Checkbox, CheckboxList, Problem, Question } from '../ui/index.js';
import { kindTexts, within } from './plan.js';
import { texts } from './texts.js';

type Said = keyof typeof texts.noted;

/** An answer that was not noted, or of which nobody knows that. */
export interface NotNoted {
  readonly no: No;
  /** The page has asked the server again since. */
  readonly isUpToDate: boolean;
}

interface InDoubtProps {
  readonly person: PersonLine;
  readonly ended: SendingEnded;
  /** Asks again what came of them, after somebody has said something. */
  readonly again: Again;
  readonly now: Date;
  readonly onNoted: (says: string) => void;
  /** Kept above the questions: after it, the question may not be there any more. */
  readonly onNotNoted: (wrong: NotNoted | undefined) => void;
}

/**
 * What somebody has to say about the letters of the last send of which Unlisted does not know enough. Give it the
 * send as its key: what is ticked stays when the page looks again, and is gone with another send.
 */
export function InDoubt(props: InDoubtProps): ReactElement {
  const { ended } = props;
  const ticks = useTicks();
  const ticksAgain = useTicksAgain();
  const { canCloseAnyway, toTell } = ended;
  const [first] = toTell;
  const counted = toTell.filter(isCounted).length;
  return (
    <>
      {ended.folderUnreadable === true ? (
        ended.open.length === 0 ? null : (
          <Card title={texts.cannotRead}>
            <p>{texts.cannotReadText(ended.open.length)}</p>
            <p>{texts.cannotReadWait}</p>
          </Card>
        )
      ) : (
        <>
          <WhetherTheyWent {...props} ticks={ticks} />
          <WhatTheyCountAs {...props} ticks={ticksAgain} />
        </>
      )}
      {first === undefined ? null : canCloseAnyway ? (
        // Nothing tells them any more.
        toTell.map((letter) => <NotTold key={partOf(letter)} {...props} letter={letter} />)
      ) : (
        <Card
          title={
            toTell.length === 1
              ? texts.telling(first.company, isCounted(first))
              : texts.tellingMany(toTell.length - counted, counted)
          }
        >
          <p>{texts.tellingText}</p>
        </Card>
      )}
    </>
  );
}

/** The first question, about those of which nobody has said anything yet. */
function WhetherTheyWent(props: InDoubtProps & { readonly ticks: Ticks }): ReactElement | null {
  const { ended, person } = props;
  const letters = ended.open.filter(({ said }) => said === 'nothing');
  const [only] = letters;
  if (only === undefined) return null;
  if (letters.length === 1) return <OneLetter key={partOf(only)} {...props} letter={only} />;
  if (isOwner(person)) return <WhichWent {...props} letters={letters} />;
  return (
    <Card title={texts.didTheyGo(letters.length)}>
      <p>
        {whyNobodyKnows(ended, letters.length)} {texts.atMost(ended.openAtMost, letters.length)}
      </p>
      <p>{texts.onlyOwnerSays}</p>
    </Card>
  );
}

/** The second one, about those of which somebody cannot tell. */
function WhatTheyCountAs(
  props: InDoubtProps & { readonly ticks: TicksAgain },
): ReactElement | null {
  const { ended, person } = props;
  const letters = ended.open.filter(({ said }) => said === 'cannot-tell');
  const [only] = letters;
  if (only === undefined) return null;
  if (letters.length === 1) return <WhatCounts key={partOf(only)} {...props} letter={only} />;
  if (isOwner(person)) return <WhichAgain {...props} letters={letters} />;
  return (
    <Card title={texts.shouldGoAgain(letters.length)}>
      <p>
        {texts.nobodyCanTell(letters.length)}{' '}
        {ended.unsureAtMost === undefined
          ? null
          : texts.canHaveGone(ended.unsureAtMost, letters.length)}
      </p>
      <p>
        {texts.onlyOwnerSays} {texts.noneUntilSaid}
      </p>
    </Card>
  );
}

/** What is ticked in the first list. */
const useTicks = () => {
  const [marks, setMarks] = useState<ReadonlyMap<string, 'went' | 'unsure'>>(new Map());
  const [canBeUnsure, setCanBeUnsure] = useState(false);
  return { marks, setMarks, canBeUnsure, setCanBeUnsure };
};
type Ticks = ReturnType<typeof useTicks>;

/** What is ticked in the second one. */
const useTicksAgain = () => {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  return { ticked, setTicked };
};
type TicksAgain = ReturnType<typeof useTicksAgain>;

/** It went only as far as somebody chose that, and the company may never have got it. */
const isCounted = ({ said }: SendingEnded['toTell'][number]): boolean => said === 'count-as-sent';

/** Says that an answer was not noted, or that nobody knows it, which is no reason to answer otherwise. */
export function NotNotedNote({ no, isUpToDate }: NotNoted): ReactElement {
  const isRefused = no.failure.kind === 'answer' && no.failure.status < 500;
  return isRefused ? (
    <Refused no={no} title={texts.notNoted} />
  ) : (
    <Problem failure={no.failure} title={texts.maybeNoted}>
      {isUpToDate ? texts.maybeNotedNow : texts.maybeNotedLater}
    </Problem>
  );
}

const whyNobodyKnows = ({ stopped }: SendingEnded, count: number): string =>
  stopped?.why === 'server-unreachable' ? texts.didItGoNoAnswer : texts.didItGoText(count);

/** Sends an answer, and shows what the server makes of it. */
function useNoting({ again, onNoted, onNotNoted }: InDoubtProps) {
  const { saving, save } = useSaving();
  const note = (send: () => Promise<Sent<unknown>>, says: string) => {
    save(async () => {
      onNotNoted(undefined);
      const sent = await send();
      if (sent.ok) onNoted(says);
      // Also after a no: somebody else can have answered, or only this answer got lost.
      const failure = await again();
      if (!sent.ok) onNotNoted({ no: sent, isUpToDate: failure === undefined });
      return undefined;
    });
  };
  return { note, saving };
}

function useSaying(props: InDoubtProps, letter: NamedLetter) {
  const server = useServer();
  const { note, saving } = useNoting(props);
  const say = (said: Said) => {
    note(
      () =>
        server.send(ROUTES.sayWhatWent, {
          params: { personId: props.person.id },
          body: { sendId: props.ended.id, letters: [nameOnly(letter)], said },
        }),
      texts.noted[said](letter.company),
    );
  };
  return { say, saving };
}

interface OneProps<Letter extends NamedLetter> extends InDoubtProps {
  readonly letter: Letter;
}

/** One that the removal tool has noted, to hold against what is in the mailbox. */
function forCertain({ saidToHaveGone = [], went }: SendingEnded): string | undefined {
  const said = new Set(saidToHaveGone.map(partOf));
  return went.find((letter) => !said.has(partOf(letter)))?.company;
}

/** Nobody knows whether this one went. Only the person can find out, and nothing goes until they have said. */
function OneLetter(props: OneProps<SendingEnded['open'][number]>): ReactElement {
  const { ended, letter, now, person } = props;
  const { say, saving } = useSaying(props, letter);
  const [asks, setAsks] = useState(false);
  const cannotHaveGone = ended.openAtMost === 0;
  const button = (label: string, onClick: () => void) => (
    <Button disabled={saving} onClick={onClick}>
      {label}
    </Button>
  );
  return (
    <Card title={texts.didItGo(within(letter))}>
      <p>
        {whyNobodyKnows(ended, 1)} <b>{texts.lookIntoSent}</b> {texts.ifThere}
      </p>
      <p>
        {cannotHaveGone ? `${texts.itCannot} ` : null}
        {texts.itWasToGo(letter, ended.beganAt && moment(ended.beganAt, now))}
      </p>
      {isOwner(person) ? (
        <>
          <p>{texts.noCopies(forCertain(ended), 1)}</p>
          <Buttons>
            {button(texts.itWent, () => {
              if (cannotHaveGone) setAsks(true);
              else say('went');
            })}
            {button(texts.itDidNot, () => {
              say('did-not-go');
            })}
            {button(texts.cannotTell, () => {
              say('cannot-tell');
            })}
          </Buttons>
        </>
      ) : (
        <p>{texts.onlyOwnerSays}</p>
      )}
      {asks ? (
        <Question
          title={texts.itWentAfterAll}
          yes={texts.itWent}
          no={texts.lookAgain}
          onYes={() => {
            setAsks(false);
            say('went');
          }}
          onClose={() => {
            setAsks(false);
          }}
        >
          <p>
            {texts.itCannot} {texts.maybeEarlier}
          </p>
        </Question>
      ) : null}
    </Card>
  );
}

/** Nobody can tell whether it went, so the person has to choose what counts. */
function WhatCounts(props: OneProps<NamedLetter>): ReactElement {
  const { ended, letter, person } = props;
  const { say, saving } = useSaying(props, letter);
  const button = (said: Said, label: string) => (
    <Buttons>
      <Button
        disabled={saving}
        onClick={() => {
          say(said);
        }}
      >
        {label}
      </Button>
    </Buttons>
  );
  return (
    <Card title={texts.didItGo(within(letter))}>
      {isOwner(person) ? (
        <>
          <p>
            {texts.thenWhat}
            {ended.unsureAtMost === 0 ? ` ${texts.itCannot}` : null}
          </p>
          {button('send-again', texts.sendAgain)}
          <p>{texts.sendAgainText}</p>
          {button('count-as-sent', texts.countAsSent)}
          <p>{texts.countAsSentText}</p>
        </>
      ) : (
        <p>{texts.onlyOwnerSays}</p>
      )}
    </Card>
  );
}

/** Somebody has said that it went, and the removal tool could not be told. Nothing else goes before it is. */
function NotTold(props: OneProps<SendingEnded['toTell'][number]>): ReactElement {
  const { letter, person } = props;
  const { say, saving } = useSaying(props, letter);
  return (
    <Card title={texts.notTold(letter.company, isCounted(letter))}>
      <p>{texts.notToldText}</p>
      {isOwner(person) ? (
        <Buttons>
          <Button
            look="main"
            disabled={saving}
            onClick={() => {
              say(letter.said ?? 'went');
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
    </Card>
  );
}

/**
 * One question for all letters of which nobody knows. Somebody ticks those that they see in their mailbox, and
 * one press notes all: those went, and the others did not. Nothing is ticked before, and where the answer is
 * easily a mistake, it is asked once more. It refuses nothing that can be true.
 */
function WhichWent(
  props: InDoubtProps & { readonly letters: SendingEnded['open']; readonly ticks: Ticks },
): ReactElement {
  const { ended, letters, now, person, ticks } = props;
  const server = useServer();
  const { note, saving } = useNoting(props);
  const { canBeUnsure, marks, setCanBeUnsure, setMarks } = ticks;
  const [asks, setAsks] = useState(false);
  const those = (mark: 'went' | 'unsure' | undefined) =>
    letters.filter((letter) => marks.get(partOf(letter)) === mark);
  const [went, unsure, others] = [those('went'), those('unsure'), those(undefined)];
  const [count, countUnsure, countOthers] = [went.length, unsure.length, others.length];
  const { openAtMost } = ended;
  const isMore = openAtMost !== undefined && count > openAtMost;
  const isNone = count === 0 && countOthers > 0;
  const label = texts.noteThem(count, countOthers, countUnsure);
  const mark = (letter: NamedLetter, as: 'went' | 'unsure', isOn: boolean) => {
    setMarks((before) => {
      const after = new Map(before);
      if (isOn) after.set(partOf(letter), as);
      else after.delete(partOf(letter));
      return after;
    });
  };
  const noteAll = () => {
    setAsks(false);
    note(
      () =>
        server.send(ROUTES.sayWhichWent, {
          params: { personId: person.id },
          body: {
            sendId: ended.id,
            went: went.map(nameOnly),
            didNotGo: others.map(nameOnly),
            cannotTell: unsure.map(nameOnly),
          },
        }),
      texts.notedThem(count, countOthers, countUnsure),
    );
  };
  return (
    <Card title={texts.whichWent}>
      <p>
        {whyNobodyKnows(ended, letters.length)} <b>{texts.atMost(openAtMost, letters.length)}</b>
      </p>
      <p>{texts.tickThose(ended.beganAt && moment(ended.beganAt, now))}</p>
      <p>{texts.inOrder}</p>
      <p>{texts.noCopies(forCertain(ended), letters.length)}</p>
      <CheckboxList label={texts.whichWent}>
        {letters.map((letter) => {
          const its = marks.get(partOf(letter));
          return (
            <Checkbox
              key={partOf(letter)}
              label={letter.company}
              small={texts.findIt(kindTexts(letter.kind).one, letter)}
              checked={its === 'went'}
              disabled={saving}
              onChange={(isOn) => {
                mark(letter, 'went', isOn);
              }}
              more={
                canBeUnsure ? (
                  <Checkbox
                    label={texts.notSureAbout(letter.company)}
                    checked={its === 'unsure'}
                    disabled={saving}
                    onChange={(isOn) => {
                      mark(letter, 'unsure', isOn);
                    }}
                  />
                ) : undefined
              }
            />
          );
        })}
      </CheckboxList>
      {canBeUnsure ? <p>{texts.whenUnsure}</p> : null}
      <Buttons>
        <Button
          look="main"
          disabled={saving}
          onClick={() => {
            if (isNone || isMore) setAsks(true);
            else noteAll();
          }}
        >
          {isNone && countUnsure === 0 ? texts.noneWentAsk : isNone || isMore ? `${label}…` : label}
        </Button>
        <Button
          disabled={saving || (canBeUnsure && countOthers === 0)}
          onClick={() => {
            if (canBeUnsure) for (const letter of others) mark(letter, 'unsure', true);
            else setCanBeUnsure(true);
          }}
        >
          {canBeUnsure ? texts.othersUnsure : texts.someUnsure}
        </Button>
      </Buttons>
      {asks ? (
        <Question
          title={isMore ? texts.moreThanCan(count) : texts.noneWentTitle(countUnsure > 0)}
          yes={isMore ? label : texts.noneWentYes(countUnsure > 0)}
          no={texts.lookAgain}
          onYes={noteAll}
          onClose={() => {
            setAsks(false);
          }}
        >
          {isMore ? (
            <p>
              {texts.moreThanCanText(openAtMost)} {texts.maybeEarlier}
            </p>
          ) : (
            <>
              <p>{texts.noneWentText(countOthers)}</p>
              <p>{texts.noneWentNoCopies(forCertain(ended))}</p>
            </>
          )}
        </Question>
      ) : null}
    </Card>
  );
}

/**
 * One question for all letters of which somebody cannot tell whether they went. Those that are ticked go again with
 * the next send, and the others count as sent. Either can be wrong: a company gets its letter twice, or never. So
 * nothing is ticked before, and nothing is noted before a question that says both, also when none or all are ticked.
 */
function WhichAgain(
  props: InDoubtProps & { readonly letters: SendingEnded['open']; readonly ticks: TicksAgain },
): ReactElement {
  const { ended, letters, person, ticks } = props;
  const { setTicked, ticked } = ticks;
  const server = useServer();
  const { note, saving } = useNoting(props);
  // What the question is about. It does not change under somebody who reads it, and exactly this is sent.
  const [asking, setAsking] = useState<Shares>();
  const shares: Shares = {
    again: letters.filter((letter) => ticked.has(partOf(letter))),
    counted: letters.filter((letter) => !ticked.has(partOf(letter))),
    atMost: ended.unsureAtMost,
  };
  const { unsureAtMost } = ended;
  const isAll = shares.counted.length === 0;
  const noteAll = ({ again, counted }: Shares) => {
    setAsking(undefined);
    note(
      () =>
        server.send(ROUTES.sayWhatCounts, {
          params: { personId: person.id },
          body: {
            sendId: ended.id,
            sendAgain: again.map(nameOnly),
            countAsSent: counted.map(nameOnly),
          },
        }),
      texts.notedAgain(again.length, counted.length),
    );
  };
  return (
    <Card title={texts.whichAgain}>
      <p>
        {texts.nobodyCanTell(letters.length)}{' '}
        {unsureAtMost === undefined ? null : (
          <b>{texts.canHaveGone(unsureAtMost, letters.length)}</b>
        )}
      </p>
      <p>{texts.tickAgain}</p>
      {unsureAtMost !== undefined && unsureAtMost > 0 && unsureAtMost < letters.length ? (
        <p>{texts.mostLikelyFirst}</p>
      ) : null}
      <CheckboxList label={texts.whichAgain}>
        {letters.map((letter) => {
          const part = partOf(letter);
          return (
            <Checkbox
              key={part}
              label={letter.company}
              small={texts.findIt(kindTexts(letter.kind).one, letter)}
              checked={ticked.has(part)}
              disabled={saving}
              onChange={(isOn) => {
                setTicked((before) => {
                  const after = new Set(before);
                  if (isOn) after.add(part);
                  else after.delete(part);
                  return after;
                });
              }}
            />
          );
        })}
      </CheckboxList>
      <p>{texts.canLeave}</p>
      <Buttons>
        <Button
          look="main"
          disabled={saving}
          onClick={() => {
            setAsking(shares);
          }}
        >
          {`${texts.againAndCounted(shares.again.length, shares.counted.length)}…`}
        </Button>
        <Button
          disabled={saving}
          onClick={() => {
            setTicked(new Set(isAll ? [] : letters.map(partOf)));
          }}
        >
          {isAll ? texts.untickAll : texts.tickAll}
        </Button>
      </Buttons>
      {asking === undefined ? null : (
        <AskWhatFollows
          {...asking}
          onYes={() => {
            noteAll(asking);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        />
      )}
    </Card>
  );
}

interface Shares {
  readonly again: SendingEnded['open'];
  readonly counted: SendingEnded['open'];
  /** How many of both together can have gone at most. Undefined when nobody can tell. */
  readonly atMost: number | undefined;
}

/** What follows from it, with both numbers, before anything is noted. */
function AskWhatFollows(
  props: Shares & { readonly onYes: () => void; readonly onClose: () => void },
): ReactElement {
  const { atMost, onClose, onYes } = props;
  const [again, counted] = [props.again.length, props.counted.length];
  const neverWent = atMost === undefined ? 0 : counted - atMost;
  return (
    <Question
      title={texts.againTitle(again, counted)}
      yes={texts.noteIt(texts.againAndCounted(again, counted))}
      no={texts.chooseAgain}
      onYes={onYes}
      onClose={onClose}
    >
      <p>{texts.theseAgain(again, counted === 0)}</p>
      <p>
        {texts.theseCount(counted, again === 0)}
        {neverWent > 0 ? ` ${texts.neverWent(neverWent, counted)}` : null}
      </p>
      <p>{texts.nothingNow}</p>
    </Question>
  );
}
