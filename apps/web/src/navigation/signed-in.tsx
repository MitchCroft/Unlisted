import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { ROUTES, type WhoIsSignedIn } from '@unlisted/core';
import { Server, type Fetch, type Sent } from '../server/send.js';
import { ServerContext, useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { Button, DoorFrame, PageTitle } from '../ui/index.js';
import { AccountContext } from './account.js';
import { texts } from './texts.js';

/**
 * Around all screens: asks who is signed in, and shows the screens only to them. Everything on the page goes
 * when somebody else signs in or nobody is signed in any more. When the same person has signed in again in
 * another tab, it stays, with what was typed.
 */
export function SignedIn(props: {
  readonly fetch: Fetch;
  readonly children: ReactNode;
}): ReactElement {
  const [asked, setAsked] = useState(0);
  const askAgain = () => {
    setAsked((before) => before + 1);
  };
  const [server] = useState(() => new Server({ fetch: props.fetch, onWhoChanged: askAgain }));
  const [got, setGot] = useState<Sent<WhoIsSignedIn>>();
  const [wasSignedIn, setWasSignedIn] = useState(false);

  useEffect(() => {
    const given = new AbortController();
    void server.send(ROUTES.whoIsSignedIn, {}, given.signal).then((sent) => {
      if (given.signal.aborted) return;
      if (sent.ok) setWasSignedIn(true);
      // Without an answer nobody knows whether anything has changed.
      setGot((before) => (before?.ok === true && !sent.ok && !isSignedOut(sent) ? before : sent));
    });
    return () => {
      given.abort();
    };
  }, [server, asked]);

  if (got?.ok === true) {
    return (
      <ServerContext value={server}>
        <WithPeople key={got.answer.id} who={got.answer}>
          {props.children}
        </WithPeople>
      </ServerContext>
    );
  }
  if (got !== undefined && isSignedOut(got)) {
    return <SignedOut wasSignedIn={wasSignedIn} lookAgain={askAgain} />;
  }
  const again = () => {
    setGot(undefined);
    askAgain();
    // What went wrong is on the page again if it does.
    return Promise.resolve(undefined);
  };
  return (
    <DoorFrame>
      <WhenLoaded
        from={
          got === undefined
            ? { state: 'loading' }
            : { state: 'failed', failure: got.failure, error: got.error, again }
        }
        what={texts.loadingWho}
      >
        {() => null}
      </WhenLoaded>
    </DoorFrame>
  );
}

const isSignedOut = (sent: Sent<unknown>): boolean => !sent.ok && sent.error?.statusCode === 401;

function WithPeople(props: {
  readonly who: WhoIsSignedIn;
  readonly children: ReactNode;
}): ReactElement {
  const people = useAnswer(ROUTES.people, {});
  if (people.state === 'there') {
    return (
      <AccountContext
        value={{ who: props.who, ...people.answer, peopleChanged: () => void people.again() }}
      >
        {props.children}
      </AccountContext>
    );
  }
  return (
    <DoorFrame>
      <WhenLoaded from={people} what={texts.loadingPeople}>
        {() => null}
      </WhenLoaded>
    </DoorFrame>
  );
}

/** Stands where the page to sign in will be (#14). The address stays, so signing in leads back to it. */
function SignedOut(props: {
  /** Then there may have been something on the page that was not saved. */
  readonly wasSignedIn: boolean;
  readonly lookAgain: () => void;
}): ReactElement {
  return (
    <DoorFrame>
      <PageTitle lead={props.wasSignedIn ? texts.signedOutSince : texts.signedOutLead}>
        {texts.signedOut}
      </PageTitle>
      <Button onClick={props.lookAgain}>{texts.lookAgain}</Button>
    </DoorFrame>
  );
}
