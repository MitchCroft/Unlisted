import { useState, type ReactElement } from 'react';
import { ROUTES, type PersonAnswer, type ReplyTexts } from '@unlisted/core';
import { useIsOwn } from '../navigation/account.js';
import { useAnswer, useSaving, useServer } from '../server/use-server.js';
import { Choices, Note, Outcome, Problem, Question, Section, SmallText } from '../ui/index.js';
import { texts } from './texts.js';

const WAYS = ['read-by-the-app', 'pasted', 'nothing'] as const satisfies readonly ReplyTexts[];

/** The three ways for the text of a reply, in the set-up, which is also where settings are changed later. */
export function ReplyTextsChoice(props: {
  readonly person: PersonAnswer;
  /** There is no mailbox to read in, and there will be none. */
  readonly isByHand: boolean;
  /** Only what was chosen, because other parts of the person can be newer by then. */
  readonly onSaved: (replyTexts: ReplyTexts) => void;
}): ReactElement {
  const { person, isByHand, onSaved } = props;
  const mailbox = useIsOwn(person.id) ? texts.yourMailbox : texts.theMailbox;
  const server = useServer();
  const { saving, failure, save, forget } = useSaving();
  /** How many texts go away after a yes, and whether that is another number than a moment ago. */
  const [asking, setAsking] = useState<{ readonly texts: number; readonly isNew: boolean }>();
  const [isSaved, setIsSaved] = useState(false);
  const [isUnknown, setIsUnknown] = useState(false);
  const params = { personId: person.id };
  const mayChoose = person.mayDo === 'everything';

  // A choice that cannot be read comes as "nothing", so only then there is something to ask.
  const mayBeDamaged = person.replyTexts === 'nothing' && !isSaved;
  const replies = useAnswer(
    ROUTES.replies,
    mayBeDamaged ? { params, query: { show: 'to-read' } } : undefined,
  );
  const isDamaged = mayBeDamaged && replies.state === 'there' && replies.answer.choiceIsDamaged;

  const store = (replyTexts: ReplyTexts) => {
    setAsking(undefined);
    setIsSaved(true);
    onSaved(replyTexts);
  };
  /** Undefined when nobody knows. */
  const isRepaired = async (): Promise<boolean | undefined> => {
    const now = await server.send(ROUTES.replies, { params, query: { show: 'to-read' } });
    return now.ok ? !now.answer.choiceIsDamaged : undefined;
  };
  const send = (replyTexts: ReplyTexts, deletes?: number) => {
    save(async () => {
      setIsSaved(false);
      setIsUnknown(false);
      const sent = await server.send(ROUTES.chooseReplyTexts, {
        params,
        body: { replyTexts, ...(deletes === undefined ? {} : { deletes }) },
      });
      if (sent.ok) {
        store(sent.answer.replyTexts);
        return undefined;
      }
      if (sent.error?.reason === 'confirm-delete-replies') {
        setAsking({ texts: sent.error.details.texts, isNew: deletes !== undefined });
        return undefined;
      }
      setAsking(undefined);
      if (sent.error !== undefined) return sent.failure;
      // Only the answer may have got lost, so the server says what is so.
      const now = await server.send(ROUTES.person, { params });
      const isSo = !now.ok
        ? undefined
        : now.answer.replyTexts !== replyTexts
          ? false
          : // A damaged one comes as "nothing" too.
            replyTexts !== 'nothing' || !isDamaged || (await isRepaired());
      if (isSo === true) {
        store(replyTexts);
        return undefined;
      }
      setIsUnknown(isSo === undefined);
      return sent.failure;
    });
  };

  const ways = isByHand ? WAYS.filter((way) => way !== 'read-by-the-app') : WAYS;
  return (
    <Section title={texts.question}>
      {isDamaged ? (
        <Note kind="stopped" title={texts.choiceDamaged}>
          <p>{texts.choiceDamagedText}</p>
        </Note>
      ) : null}
      <Choices<ReplyTexts | ''>
        question={texts.question}
        value={isDamaged ? '' : person.replyTexts}
        options={ways.map((value) => ({
          value,
          label: texts.way[value].label,
          small: isByHand ? texts.way[value].smallByHand() : texts.way[value].small(mailbox),
          disabled: !mayChoose && value !== person.replyTexts,
        }))}
        onChange={(way) => {
          // While a choice is on its way, its answer decides what is there.
          if (way === '' || saving || !mayChoose) return;
          forget();
          send(way);
        }}
      />
      {mayChoose ? null : <SmallText>{texts.onlyOwnerChooses}</SmallText>}
      <Outcome>
        {saving && asking === undefined ? (
          <p>{texts.saving}</p>
        ) : isSaved ? (
          <p>{texts.saved}</p>
        ) : null}
      </Outcome>
      {failure === undefined ? null : (
        <Problem failure={failure} title={isUnknown ? texts.notKnown : texts.notSaved} />
      )}
      {asking === undefined ? null : (
        <Question
          title={texts.takeOut(asking.texts)}
          yes={texts.yesTakeOut(asking.texts)}
          busy={saving}
          onYes={() => {
            send('nothing', asking.texts);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          {asking.isNew ? <p>{texts.moreNow}</p> : null}
          <p>{texts.takeOutText(asking.texts)}</p>
        </Question>
      )}
    </Section>
  );
}
