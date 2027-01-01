import { useState, type ReactElement } from 'react';
import {
  ROUTES,
  type PersonLine,
  type ReplyAnswer,
  type ReplyLine,
  type ReplyTexts,
} from '@unlisted/core';
import { Refused, type No } from '../letters/refused.js';
import { useSaving, useServer } from '../server/use-server.js';
import { longDay } from '../time/dates.js';
import { Note, PlainText, Section } from '../ui/index.js';
import { isLost } from './look.js';
import { PasteForm } from './paste-form.js';
import { texts } from './texts.js';

/** Whether somebody can add the text of a reply. `not-yet` comes by itself. */
export const canPasteText = (
  { mayDo }: PersonLine,
  { text }: ReplyLine,
  /** What the person wants at this moment. Undefined while nobody knows. */
  chosen: ReplyTexts | undefined,
): boolean =>
  mayDo !== 'view' &&
  chosen !== undefined &&
  chosen !== 'nothing' &&
  (text === 'not-fetched' || text === 'too-old' || text === 'switched-off');

/** Whether somebody can write its text again. Nobody writes over one from the mailbox. */
export const canChangeText = ({ mayDo }: PersonLine, { text, content }: ReplyAnswer): boolean =>
  mayDo !== 'view' && text === 'pasted' && content !== undefined;

/** What came of a press, and the text that is there by now if it is another one. */
interface NotDone {
  readonly no: No;
  readonly now?: string | undefined;
}

/** The text of a reply, from the mailbox or from paper. It is only for the timeline. */
export function PasteText(props: {
  readonly person: PersonLine;
  readonly reply: ReplyLine;
  /** The text that is changed, as the page shows it. Undefined for one that has none. */
  readonly before: ReplyAnswer | undefined;
  readonly onSaved: () => void;
  /** What the page knows of the reply is older than what the server has. */
  readonly onChanged: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { person, reply, onSaved, onChanged, onCancel } = props;
  const server = useServer();
  const { save, saving } = useSaving();
  const [notDone, setNotDone] = useState<NotDone>();
  /** The newest text that this page has shown. Only that one is replaced. */
  const [seen, setSeen] = useState(props.before);
  /** An answer was lost, or the newest text could not be shown. */
  const [isUnsure, setIsUnsure] = useState(false);
  const isChange = props.before !== undefined;
  const day = longDay(reply.receivedAt);
  const params = { personId: person.id, replyId: reply.id };

  const showNewest = async (no: No) => {
    const sent = await server.send(ROUTES.reply, { params });
    if (sent.ok) setSeen(sent.answer);
    setIsUnsure(!sent.ok);
    setNotDone({ no, now: sent.ok ? sent.answer.content?.text : undefined });
  };
  return (
    <Section title={isChange ? texts.changeTextOf(day) : texts.textOf(day)}>
      <PasteForm
        label={texts.textLabel}
        below={isChange ? texts.changeBelow : texts.textBelow}
        before={seen?.content?.text}
        isUnsure={isUnsure}
        save={texts.saveText}
        saving={texts.saving}
        isSaving={saving}
        onCancel={onCancel}
        onSave={(text) => {
          save(async () => {
            setNotDone(undefined);
            const insteadOf = seen?.textMark;
            const body = { text, ...(insteadOf === undefined ? {} : { insteadOf }) };
            const sent = await server.send(ROUTES.pasteReplyText, { params, body });
            if (sent.ok) {
              onSaved();
              return undefined;
            }
            const reason = sent.error?.reason;
            if (reason === 'text-changed') await showNewest(sent);
            else setNotDone({ no: sent });
            if (isLost(sent)) setIsUnsure(true);
            if (isLost(sent) || reason === 'has-text' || reason === 'text-changed') onChanged();
            return undefined;
          });
        }}
      >
        {notDone === undefined ? null : <NotSaved {...notDone} />}
      </PasteForm>
    </Section>
  );
}

function NotSaved({ no, now }: NotDone): ReactElement {
  const reason = no.error?.reason;
  if (isLost(no)) {
    return (
      <Note kind="error" title={texts.textNotKnown}>
        <p>{texts.textAgain}</p>
      </Note>
    );
  }
  if (reason === 'text-changed') {
    return (
      <Note kind="error" title={texts.textNotSaved}>
        <p>{now === undefined ? texts.textChangedUnseen : texts.textChanged}</p>
        {now === undefined ? null : <PlainText text={now} />}
      </Note>
    );
  }
  if (reason === 'has-text' || reason === 'texts-off' || reason === 'unreadable') {
    return (
      <Note kind="error" title={texts.textNotSaved}>
        <p>{texts.textWhyNot[reason]}</p>
      </Note>
    );
  }
  return <Refused no={no} title={texts.textNotSaved} />;
}
