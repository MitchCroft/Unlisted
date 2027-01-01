import { useState, type ReactElement } from 'react';
import { ROUTES, type PersonLine, type ReplyLine } from '@unlisted/core';
import { useIsOwn } from '../navigation/account.js';
import { useSaving, useServer } from '../server/use-server.js';
import type { Failure } from '../ui/index.js';
import { Button, Problem } from '../ui/index.js';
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
}): ReactElement {
  const { personId, replies, readIn, onRead } = props;
  const server = useServer();
  const isOwn = useIsOwn(personId);
  const { save } = useSaving();
  const [failure, setFailure] = useState<Failure>();
  const press = () => {
    save(async () => {
      setFailure(undefined);
      for (const replyId of replies) {
        const sent = await server.send(ROUTES.markReplyRead, { params: { personId, replyId } });
        // It is marked by then. The server only cannot read back what is damaged.
        if (sent.ok || sent.error?.reason === 'unreadable') continue;
        setFailure(sent.failure);
        // Some can be marked already.
        if (replies.length > 1) onRead();
        return undefined;
      }
      onRead(texts.marked);
      return undefined;
    });
  };
  return (
    <>
      <div>
        <Button look={readIn === 'app' ? 'main' : 'plain'} onClick={press}>
          {readIn === 'app' ? texts.markRead : texts.looked(replies.length, isOwn)}
        </Button>
      </div>
      {failure === undefined ? null : <Problem failure={failure} title={texts.notMarked} />}
    </>
  );
}
