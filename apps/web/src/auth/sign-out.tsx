import type { ReactElement } from 'react';
import { ROUTES } from '@unlisted/core';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Buttons, Problem } from '../ui/index.js';
import { useLeaveTo } from './leave-to.js';
import { texts } from './texts.js';
import { useSignedOut } from './use-who.js';
import { keepSignOut } from './way-out.js';

/**
 * The page stays when it did not work: no script can take the session away, so somebody has to know. When the
 * session began at the sign-in service, the browser goes there afterwards, to sign out there too.
 */
export function SignOut(): ReactElement {
  const server = useServer();
  const signedOut = useSignedOut();
  const leaveTo = useLeaveTo();
  const { save, saving, failure } = useSaving();
  const signOut = () => {
    save(async () => {
      const sent = await server.send(ROUTES.signOut, {});
      // That is the answer only when there is no session at all, so there is nothing left to end.
      if (!sent.ok && sent.error?.statusCode !== 401) return sent.failure;
      // First of all here, in every tab. Nobody knows yet whether the service answers.
      signedOut();
      if (sent.ok && sent.answer !== undefined) {
        keepSignOut(sent.answer.sentBackWith);
        leaveTo(sent.answer.goTo);
      }
      return undefined;
    });
  };
  return (
    <>
      {failure === undefined ? null : <Problem failure={failure} title={texts.notOut} />}
      <Buttons>
        <Button onClick={signOut}>{saving ? texts.signingOut : texts.signOut}</Button>
      </Buttons>
    </>
  );
}
