import { useCallback, useState, type ReactElement, type ReactNode } from 'react';
import { ROUTES, type PersonLine, type RequestAnswer } from '@unlisted/core';
import { Refused } from '../letters/refused.js';
import { texts as letterTexts } from '../letters/texts.js';
import { pageOf } from '../navigation/people.js';
import { useLookAgain } from '../server/use-look-again.js';
import { useAnswer, useSaving, useServer, type Again } from '../server/use-server.js';
import { LetterSheetOf, LinkList, Note, PlainText, Question, Section, Words } from '../ui/index.js';
import { CheckNow } from './check-now.js';
import { PasteForm } from './paste-form.js';
import { texts } from './texts.js';
import { useWork, type Came } from './use-work.js';

/** What waits for this request, exactly as it is now, for the question whether somebody sent it. */
interface Waits {
  readonly fingerprint: string;
  readonly text: string;
  /** Undefined for the text of a form. */
  readonly letter: { readonly to: string; readonly subject: string } | undefined;
  /** The request went before, so an answer to that is possible. */
  readonly isAgain: boolean;
}

const repliesIn = ({ timeline }: RequestAnswer) =>
  timeline.flatMap((entry) => (entry.kind === 'reply' ? [entry.reply] : []));

/** Those that came another way than from the mailbox. */
const addedAfter = (known: ReadonlySet<string>, request: RequestAnswer) =>
  repliesIn(request).filter(
    ({ id, text }) => !known.has(id) && text !== 'kept' && text !== 'not-yet',
  );

/** An answer to what was written already comes after the letter went, so nobody asks about that one. */
function waitsIn({ waiting, form }: RequestAnswer): Waits | undefined {
  const letter = waiting.find(({ followUp }) => followUp === undefined);
  if (letter !== undefined) {
    const { fingerprint, goesAgain, text, to, subject } = letter;
    return { fingerprint, text, letter: { to, subject }, isAgain: goesAgain !== undefined };
  }
  if (form?.text === undefined) return undefined;
  return { fingerprint: form.fingerprint, text: form.text, letter: undefined, isAgain: false };
}

interface InTheWay {
  readonly reason: string;
  /** Of the requests that a text names. */
  readonly refs: readonly string[];
}

/** What has to be settled first, whether the server said it at once or only the work found it. */
function inTheWayOf(came: Came): InTheWay | undefined {
  if (came.kind === 'lost') return undefined;
  if (came.kind === 'refused') {
    const { error } = came.no;
    if (error?.reason === undefined) return undefined;
    const refs = error.reason === 'which-request' ? error.details.refs : [];
    return { reason: error.reason, refs };
  }
  const { needs } = came.run;
  if (needs === undefined) return undefined;
  return { reason: needs.reason, refs: needs.reason === 'which-request' ? needs.refs : [] };
}

/**
 * An answer that came by post or by phone, lies in the spam, or was not found. The removal tool gets it once,
 * and nobody can say before what it makes of it.
 */
export function AddAnswer(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  readonly now: Date;
  /** Asks for the request once more. */
  readonly again: Again;
  /** It is noted. `kind` is what the removal tool made of it, if that is known. */
  readonly onNoted: (kind: string | undefined) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { person, request, now, again, onNoted, onCancel } = props;
  const server = useServer();
  const work = useWork(person.id);
  const { save, saving } = useSaving();
  const [problem, setProblem] = useState<ReactNode>();
  const [asking, setAsking] = useState<Waits & { readonly answer: string }>();
  /** The replies that were known when the answer of the server got lost. */
  const [lost, setLost] = useState<ReadonlySet<string>>();
  const isThere = lost !== undefined && addedAfter(lost, request).length > 0;
  useLookAgain(lost !== undefined && !isThere, again);
  const params = { personId: person.id, ref: request.ref };
  const whole = useAnswer(ROUTES.person, { params: { personId: person.id } });
  const isNotKept = whole.state === 'there' && whole.answer.replyTexts === 'nothing';

  const newest = async (): Promise<RequestAnswer | undefined> => {
    const sent = await server.send(ROUTES.request, { params });
    return sent.ok ? sent.answer : undefined;
  };
  const ask = async (answer: string) => {
    const fresh = await newest();
    void again();
    const waits = fresh && waitsIn(fresh);
    if (waits === undefined) {
      setProblem(<Problem title={texts.notAdded} text={texts.waitsUnseen} />);
    } else setAsking({ ...waits, answer });
  };

  const notThisOne = ({ reason, refs }: InTheWay) => {
    switch (reason) {
      case 'which-request':
        return <WhichRequest personId={person.id} refs={refs} />;
      case 'same-answer':
        return <Problem title={texts.sameAnswer} text={texts.sameAnswerText} />;
      case 'letters-changed':
      case 'letters-stayed':
        return <Problem title={texts.notAdded} text={letterTexts.refused['letters-changed']} />;
      default:
        return undefined;
    }
  };

  const add = (text: string, sentMyself?: string) => {
    save(async () => {
      setProblem(undefined);
      setLost(undefined);
      const known = new Set(repliesIn(request).map(({ id }) => id));
      const body = { text, ...(sentMyself === undefined ? {} : { sentMyself }) };
      const came = await work(server.send(ROUTES.addReply, { params, body }));
      setAsking(undefined);
      const inTheWay = inTheWayOf(came);
      if (inTheWay?.reason === 'still-waits') {
        await ask(text);
        return undefined;
      }
      const says = inTheWay && notThisOne(inTheWay);
      if (says !== undefined) setProblem(says);
      else if (came.kind === 'refused' && came.no.error?.statusCode === 404) {
        setProblem(<Problem title={texts.notAdded} text={texts.requestGone} />);
        return undefined;
      } else if (came.kind === 'refused') {
        setProblem(<Refused no={came.no} title={texts.notAdded} />);
        return undefined;
      } else if (came.kind === 'lost') {
        setLost(known);
      } else {
        const fresh = await newest();
        if (came.run.state === 'done') {
          // A look into the mailbox can have found others at the same time.
          const added = fresh === undefined ? [] : addedAfter(known, fresh);
          onNoted(added.length === 1 ? added[0]?.kind : undefined);
          return undefined;
        }
        const others = fresh && repliesIn(fresh).filter(({ id }) => !known.has(id));
        setProblem(
          <Problem
            title={others?.length === 0 ? texts.notThere : texts.notKnownAdded}
            text={came.run.outcome ?? texts.notKnownAddedText}
          />,
        );
      }
      // What is on the page is older than what came of it.
      void again();
      return undefined;
    });
  };

  return (
    <Section title={texts.addTitle}>
      <Words>
        <p>{texts.addText}</p>
      </Words>
      <LookFirst person={person} now={now} again={again} />
      <PasteForm
        label={texts.answerLabel}
        below={`${texts.answerBelow} ${isNotKept ? texts.answerNotKept : texts.answerSeen}`}
        save={texts.addIt}
        saving={texts.adding}
        isSaving={saving}
        onSave={add}
        onCancel={onCancel}
      >
        {lost === undefined ? (
          problem
        ) : (
          <Problem
            title={texts.notKnownAdded}
            text={isThere ? texts.likelyThere : texts.notKnownAddedText}
          />
        )}
      </PasteForm>
      {asking === undefined ? null : (
        <Question
          wide
          title={asking.letter === undefined ? texts.didYouForm : texts.didYou}
          yes={asking.letter === undefined ? texts.yesForm : texts.yesLetter}
          no={texts.noneSent}
          busy={saving}
          onYes={() => {
            add(asking.answer, asking.fingerprint);
          }}
          onClose={() => {
            setAsking(undefined);
            if (saving) return;
            setProblem(
              asking.isAgain ? (
                <Problem title={texts.nothingNoted} text={texts.againNotNoted} />
              ) : (
                <NotSent personId={person.id} />
              ),
            );
          }}
        >
          <p>{asking.isAgain ? texts.didYouAgain : texts.didYouText}</p>
          {asking.letter === undefined ? (
            <PlainText text={asking.text} />
          ) : (
            <LetterSheetOf
              facts={[
                { name: texts.to, value: asking.letter.to },
                { name: texts.subject, value: asking.letter.subject },
              ]}
              text={asking.text}
            />
          )}
        </Question>
      )}
    </Section>
  );
}

function Problem(props: {
  readonly title: string;
  readonly text: string;
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <Note kind="error" title={props.title}>
      <p>{props.text}</p>
      {props.children}
    </Note>
  );
}

function NotSent({ personId }: { readonly personId: string }): ReactElement {
  return (
    <Problem title={texts.nothingNoted} text={texts.nothingNotedText}>
      <LinkList links={[{ href: pageOf.companies(personId), label: texts.findCompany }]} />
    </Problem>
  );
}

/** The text names only requests to other companies. */
function WhichRequest(props: {
  readonly personId: string;
  /** None where only the work found it. */
  readonly refs: readonly string[];
}): ReactElement {
  const { personId, refs } = props;
  const all = useAnswer(
    ROUTES.requests,
    refs.length === 0 ? undefined : { params: { personId }, query: {} },
  );
  const named =
    all.state === 'there' ? all.answer.requests.filter(({ ref }) => refs.includes(ref)) : [];
  return (
    <Problem title={texts.otherRequest} text={texts.otherRequestText}>
      <LinkList
        links={
          named.length === 0
            ? [{ href: pageOf.companies(personId), label: texts.findCompany }]
            : named.map(({ ref, company }) => ({
                href: pageOf.open(personId, ref),
                label: company,
              }))
        }
      />
    </Problem>
  );
}

/** An answer that lies in the mailbox too would count twice, so a look for it comes first. */
function LookFirst(props: {
  readonly person: PersonLine;
  readonly now: Date;
  readonly again: Again;
}): ReactElement | null {
  const { person, now, again } = props;
  const overview = useAnswer(ROUTES.overview, { params: { personId: person.id } });
  const ask = overview.state === 'there' ? overview.again : undefined;
  const askBoth = useCallback<Again>(async () => {
    const [failure] = await Promise.all([ask?.() ?? Promise.resolve(undefined), again()]);
    return failure;
  }, [ask, again]);
  if (overview.state !== 'there') return null;
  const { sendsByHand, stuck } = overview.answer;
  if (sendsByHand || stuck === 'no-mailbox') return null;
  return (
    <>
      <Words>
        <p>{texts.lookFirst}</p>
      </Words>
      <CheckNow person={person} overview={overview.answer} again={askBoth} now={now} />
    </>
  );
}
