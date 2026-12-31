import type { ReactElement, ReactNode } from 'react';
import { ROUTES, type WhoIsSignedIn } from '@unlisted/core';
import { DoorPage } from '../auth/door-page.js';
import { Door } from '../auth/door.js';
import { SignOut } from '../auth/sign-out.js';
import type { OtherTabs } from '../auth/tabs.js';
import { texts as authTexts } from '../auth/texts.js';
import { SignedOutContext, useWho } from '../auth/use-who.js';
import type { Fetch } from '../server/send.js';
import { ServerContext, useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { DoorFrame } from '../ui/index.js';
import { AccountContext } from './account.js';
import { texts } from './texts.js';

/**
 * Around all screens: asks who is signed in, and shows the screens only to them. Everything on the page goes
 * when somebody else signs in or nobody is signed in any more. When the same person has signed in again in
 * another tab, it stays, with what was typed.
 */
export function SignedIn(props: {
  readonly fetch: Fetch;
  readonly tabs: OtherTabs;
  readonly children: ReactNode;
}): ReactElement {
  const { server, who, startAgain, signedIn, signedOut } = useWho(props);
  const page = () => {
    switch (who.state) {
      case 'in':
        return (
          <WithPeople key={who.who.id} who={who.who}>
            {props.children}
          </WithPeople>
        );
      case 'out':
        return <Door why={who.why} onSignedIn={signedIn} />;
      case 'no-access':
        return (
          <DoorPage title={authTexts.noAccess} lead={authTexts.noAccessText}>
            <SignOut />
          </DoorPage>
        );
      default:
        return (
          <DoorFrame>
            <WhenLoaded
              from={
                who.state === 'asking'
                  ? { state: 'loading' }
                  : {
                      ...who,
                      again: () => {
                        startAgain();
                        // What went wrong is on the page again if it does.
                        return Promise.resolve(undefined);
                      },
                    }
              }
              what={texts.loadingWho}
            >
              {() => null}
            </WhenLoaded>
          </DoorFrame>
        );
    }
  };
  return (
    <ServerContext value={server}>
      <SignedOutContext value={signedOut}>{page()}</SignedOutContext>
    </ServerContext>
  );
}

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
  // The server has no such address before #171. This goes once it has.
  if (people.state === 'failed' && people.error?.statusCode === 404) {
    return (
      <DoorPage title={authTexts.nothingYet} lead={authTexts.nothingYetText(props.who.displayName)}>
        <SignOut />
      </DoorPage>
    );
  }
  return (
    <DoorFrame>
      <WhenLoaded from={people} what={texts.loadingPeople}>
        {() => null}
      </WhenLoaded>
      {people.state === 'failed' ? <SignOut /> : null}
    </DoorFrame>
  );
}
