import type { ReactElement } from 'react';
import { ROUTES } from '@unlisted/core';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Buttons, Problem } from '../ui/index.js';
import { texts } from './texts.js';
import { useSignedOut } from './use-who.js';

/** The page stays when it did not work: no script can take the session away, so somebody has to know. */
export function SignOut(): ReactElement {
  const server = useServer();
  const signedOut = useSignedOut();
  const { save, failure } = useSaving();
  const signOut = () => {
    save(async () => {
      const sent = await server.send(ROUTES.signOut, {});
      // That is the answer only when there is no session at all, so there is nothing left to end.
      if (!sent.ok && sent.error?.statusCode !== 401) return sent.failure;
      signedOut();
      return undefined;
    });
  };
  return (
    <>
      {failure === undefined ? null : <Problem failure={failure} title={texts.notOut} />}
      <Buttons>
        <Button onClick={signOut}>{texts.signOut}</Button>
      </Buttons>
    </>
  );
}
