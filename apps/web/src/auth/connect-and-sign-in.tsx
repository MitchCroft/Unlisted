import type { ReactElement, ReactNode } from 'react';
import { ROUTES } from '@unlisted/core';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { DoorFrame, Note } from '../ui/index.js';
import { ConnectForm } from './connect-form.js';
import { DoorPage } from './door-page.js';
import { texts } from './texts.js';

/**
 * For somebody who has signed in at the service and whose address has an account here, or who has
 * disconnected theirs. It is the same page whatever kind of account that is, because it may be the one of
 * somebody else.
 */
export function ConnectAndSignIn(props: {
  readonly outcome: 'address-taken' | 'disconnected';
  readonly service: string;
  readonly onConnected: () => Promise<void>;
  readonly onOver: () => void;
  /** What is shown when nobody waits any more. */
  readonly over: ReactElement;
  /** The other ways in. */
  readonly children: ReactNode;
}): ReactElement {
  const { outcome, service, onConnected, onOver, over, children } = props;
  const waiting = useAnswer(ROUTES.whoWaits, {});
  if (waiting.state !== 'there') {
    return (
      <DoorFrame>
        <WhenLoaded from={waiting} what={texts.theWayIn}>
          {() => null}
        </WhenLoaded>
      </DoorFrame>
    );
  }
  const who = waiting.answer.waits;
  if (who === undefined) return over;
  const isTaken = outcome === 'address-taken';
  return (
    <DoorPage
      title={isTaken ? texts.addressTaken : texts.disconnected(service)}
      lead={isTaken ? texts.addressTakenText(service) : texts.disconnectedText}
    >
      <p>{texts.whoThere(service, who.displayName, who.email)}</p>
      {/* Some services say this of every address, so it is no warning. */}
      {who.isVerified || !isTaken ? null : (
        <Note title={texts.notConfirmed}>
          <p>{texts.notConfirmedText(service)}</p>
        </Note>
      )}
      <ConnectForm
        route={ROUTES.connectAndSignIn}
        service={service}
        button={texts.connectAndSignIn}
        onConnected={onConnected}
        onOver={onOver}
      />
      <p className="ui-below">{isTaken ? texts.addressTakenAsk : texts.disconnectedAsk}</p>
      {children}
    </DoorPage>
  );
}
