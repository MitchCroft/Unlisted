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

/** What somebody has to say about the letters of the last send of which Unlisted does not know enough. */
export function InDoubt(props: InDoubtProps): ReactElement {
  const { ended, person } = props;
  const asked = ended.open.filter(({ said }) => said === 'nothing');
  const [only] = asked;
  const { canCloseAnyway, toTell } = ended;
  const [first] = toTell;
  return (
    <>
      {only === undefined ? null : asked.length === 1 ? (
        <OneLetter key={partOf(only)} {...props} letter={only} />
      ) : isOwner(person) ? (
        // Another send is another list, and nothing is ticked in it.
        <WhichWent key={ended.id} {...props} letters={asked} />
      ) : (
        <Card title={texts.didTheyGo(asked.length)}>
          <p>
            {whyNobodyKnows(ended, asked.length)} {texts.atMost(ended.openAtMost, asked.length)}
          </p>
          <p>{texts.onlyOwnerSays}</p>
        </Card>
      )}
      {ended.open
        .filter(({ said }) => said === 'cannot-tell')
        .map((letter) => (
          <WhatCounts key={partOf(letter)} {...props} letter={letter} />
        ))}
      {first === undefined ? null : canCloseAnyway ? (
        // Nothing tells them any more.
        toTell.map((letter) => <NotTold key={partOf(letter)} {...props} letter={letter} />)
      ) : (
        <Card
          title={
            toTell.length === 1 ? texts.telling(first.company) : texts.tellingMany(toTell.length)
          }
        >
          <p>{texts.tellingText}</p>
        </Card>
      )}
    </>
  );
}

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
  const { letter, person } = props;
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
          <p>{texts.thenWhat}</p>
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
    <Card title={texts.notTold(letter.company)}>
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
function WhichWent(props: InDoubtProps & { readonly letters: SendingEnded['open'] }): ReactElement {
  const { ended, letters, now, person } = props;
  const server = useServer();
  const { note, saving } = useNoting(props);
  // It stays when the page looks again. What somebody has seen in their mailbox is still there.
  const [marks, setMarks] = useState<ReadonlyMap<string, 'went' | 'unsure'>>(new Map());
  const [canBeUnsure, setCanBeUnsure] = useState(false);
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
