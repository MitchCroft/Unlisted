import { useState, type ReactElement } from 'react';
import { ROUTES, type PersonLine, type ReplyLine } from '@unlisted/core';
import { useIsOwn } from '../navigation/account.js';
import { useSaving, useServer } from '../server/use-server.js';
import type { Failure } from '../ui/index.js';
import { Button, Note, Press, Problem } from '../ui/index.js';
import { isLost } from './look.js';
import { texts } from './texts.js';

/** Whether this reply waits for somebody to read it, and the one who looks at it can. */
export const canMarkRead = ({ mayDo }: PersonLine, reply: ReplyLine): boolean =>
  mayDo !== 'view' && reply.waitsToBeRead && reply.text !== 'for-owner-only';

/** Says of replies that somebody has read them, here or in the mailbox, so that they wait for nobody. */
export function MarkRead(props: {
  readonly personId: string;
  readonly replies: readonly string[];
  /** `mailbox` where the page cannot show what they say. */
  readonly readIn: 'app' | 'mailbox';
  readonly onRead: (says?: string) => void;
  /** For one of `Presses`: what it does, beside the button. */
  readonly does?: string;
}): ReactElement {
  const { personId, replies, readIn, onRead, does } = props;
  const server = useServer();
  const isOwn = useIsOwn(personId);
  const { save } = useSaving();
  const [failure, setFailure] = useState<Failure>();
  /** Those that it was about when the answer got lost. With others the page has asked what is so. */
  const [lost, setLost] = useState<string>();
  const all = replies.join(' ');
  const press = () => {
    save(async () => {
      setFailure(undefined);
      setLost(undefined);
      for (const replyId of replies) {
        const sent = await server.send(ROUTES.markReplyRead, { params: { personId, replyId } });
        // It is marked by then. The server only cannot read back what is damaged.
        if (sent.ok || sent.error?.reason === 'unreadable') continue;
        if (isLost(sent)) setLost(all);
        else setFailure(sent.failure);
        // This one, or some of them, can be marked already.
        if (isLost(sent) || replies.length > 1) onRead();
        return undefined;
      }
      onRead(texts.marked);
      return undefined;
    });
  };
  const label = readIn === 'app' ? texts.markRead : texts.looked(replies.length, isOwn);
  const came = (
    <>
      {failure === undefined ? null : <Problem failure={failure} title={texts.notMarked} />}
      {lost !== all ? null : (
        <Note kind="error" title={texts.notKnownMarked}>
          <p>{texts.againOnce}</p>
        </Note>
      )}
    </>
  );
  if (does !== undefined) {
    return (
      <Press label={label} does={does} onPress={press}>
        {came}
      </Press>
    );
  }
  return (
    <>
      <div>
        <Button look={readIn === 'app' ? 'main' : 'plain'} onClick={press}>
          {label}
        </Button>
      </div>
      {came}
    </>
  );
}
