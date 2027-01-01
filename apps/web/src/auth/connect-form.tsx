import { useState, type ReactElement, type ReactNode } from 'react';
import type { ROUTES } from '@unlisted/core';
import { useServer } from '../server/use-server.js';
import { Note } from '../ui/index.js';
import { PasswordForm } from './password-form.js';
import { texts } from './texts.js';

/**
 * Connects an account with whoever has just signed in at the service, once its password is there. Whom it
 * connects is only on the server, so the page sends nothing about them.
 */
export function ConnectForm(props: {
  readonly route: typeof ROUTES.connectAndSignIn | typeof ROUTES.connectOwn;
  readonly service: string;
  readonly button: string;
  readonly onConnected: () => Promise<void>;
  /** It took too long, so they have to go to the service again. */
  readonly onOver: () => void;
  readonly children?: ReactNode;
}): ReactElement {
  const { route, service, button, onConnected, onOver, children } = props;
  const server = useServer();
  const [losesRight, setLosesRight] = useState(false);
  return (
    <PasswordForm
      button={losesRight ? texts.connectWithoutRight : button}
      busy={texts.connecting}
      service={service}
      above={
        losesRight ? (
          <Note kind="warning" title={texts.losesRight}>
            <p>{texts.losesRightText(service)}</p>
          </Note>
        ) : undefined
      }
      send={async (password) => {
        const withoutAdminRight = losesRight ? { withoutAdminRight: true } : {};
        const sent = await server.send(route, { body: { password, ...withoutAdminRight } });
        if (sent.ok) {
          await onConnected();
          return undefined;
        }
        if (sent.error?.reason === 'loses-admin-right') {
          setLosesRight(true);
          return 'asks';
        }
        if (sent.error?.reason === 'nothing-to-connect') {
          onOver();
          return undefined;
        }
        return sent;
      }}
    >
      {children}
    </PasswordForm>
  );
}
