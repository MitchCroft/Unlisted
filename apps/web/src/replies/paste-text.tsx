import { useState, type ReactElement } from 'react';
import { ROUTES, type PersonLine, type ReplyLine, type ReplyTexts } from '@unlisted/core';
import { Refused, type No } from '../letters/refused.js';
import { useSaving, useServer } from '../server/use-server.js';
import { longDay } from '../time/dates.js';
import { Note, Section } from '../ui/index.js';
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

/** The text of a reply, from the mailbox or from paper. It is only for the timeline. */
export function PasteText(props: {
  readonly person: PersonLine;
  readonly reply: ReplyLine;
  readonly onSaved: () => void;
  /** What the page knows of the reply is older than what the server has. */
  readonly onChanged: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { person, reply, onSaved, onChanged, onCancel } = props;
  const server = useServer();
  const { save, saving } = useSaving();
  const [no, setNo] = useState<No>();
  return (
    <Section title={texts.textOf(longDay(reply.receivedAt))}>
      <PasteForm
        label={texts.textLabel}
        below={texts.textBelow}
        save={texts.saveText}
        saving={texts.saving}
        isSaving={saving}
        onCancel={onCancel}
        onSave={(text) => {
          save(async () => {
            setNo(undefined);
            const params = { personId: person.id, replyId: reply.id };
            const sent = await server.send(ROUTES.pasteReplyText, { params, body: { text } });
            if (sent.ok) {
              onSaved();
              return undefined;
            }
            setNo(sent);
            if (isLost(sent) || sent.error?.reason === 'has-text') onChanged();
            return undefined;
          });
        }}
      >
        {no === undefined ? null : <NotSaved no={no} />}
      </PasteForm>
    </Section>
  );
}

function NotSaved({ no }: { readonly no: No }): ReactElement {
  const reason = no.error?.reason;
  if (isLost(no)) {
    return (
      <Note kind="error" title={texts.textNotKnown}>
        <p>{texts.textAgain}</p>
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
