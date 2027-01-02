import { useCallback, useEffect, useRef, useState } from 'react';
import { ROUTES } from '@unlisted/core';
import { useServer } from '../server/use-server.js';

export interface Unread {
  /** Undefined until the server has said it. */
  readonly unread: number | undefined;
  readonly lookForMessages: () => void;
}

/**
 * How many messages nobody has read, for the menu. Each page asks again when it is opened, and nothing asks by
 * itself: that would keep somebody signed in who is not there. When it does not work, the menu has no number.
 */
export function useUnread(): Unread {
  const server = useServer();
  const [unread, setUnread] = useState<number>();
  const newest = useRef(0);
  const lookForMessages = useCallback(() => {
    newest.current += 1;
    const turn = newest.current;
    void server.send(ROUTES.unreadMessages, {}).then((sent) => {
      // An older answer can come after a newer one.
      if (sent.ok && turn === newest.current) setUnread(sent.answer.unread);
    });
  }, [server]);
  useEffect(
    () => () => {
      newest.current += 1;
    },
    [],
  );
  return { unread, lookForMessages };
}
