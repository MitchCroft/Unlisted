import { useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { ROUTES, type WhoIsSignedIn } from '@unlisted/core';
import { DoorPage } from '../auth/door-page.js';
import { Door } from '../auth/door.js';
import { LeaveToContext, type LeaveTo } from '../auth/leave-to.js';
import { SignOut } from '../auth/sign-out.js';
import type { OtherTabs } from '../auth/tabs.js';
import { texts as authTexts } from '../auth/texts.js';
import { OwnSessionContext, SignedOutContext, useWho } from '../auth/use-who.js';
import type { LinkInAddress } from '../links/link-in-address.js';
import { LinkPage } from '../links/link-page.js';
import { useUnread } from '../notifications/unread.js';
import type { Fetch } from '../server/send.js';
import { ServerContext, useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { DoorFrame } from '../ui/index.js';
import { AccountContext } from './account.js';
import { texts } from './texts.js';

/**
 * Around all screens: asks who is signed in, and shows the screens only to them. Everything on the page goes
 * when somebody else signs in or nobody is signed in any more. When the same person has signed in again in
 * another tab, it stays, with what was typed. Whoever opened a link sees its page before all of this.
 */
export function SignedIn(props: {
  readonly fetch: Fetch;
  readonly tabs: OtherTabs;
  readonly leaveTo: LeaveTo;
  readonly links: LinkInAddress;
  readonly children: ReactNode;
}): ReactElement {
  const { server, who, startAgain, signedIn, signedOut, ownSession } = useWho(props);
  const link = useSyncExternalStore(props.links.listen, props.links.now);
  const page = () => {
    // Before everything else, and not before it is clear whether somebody is signed in, and who.
    if (link !== undefined && who.state !== 'asking' && who.state !== 'failed') {
      return (
        <LinkPage
          key={link.number}
          link={link}
          who={who.state === 'in' ? who.who : undefined}
          onLeave={props.links.leave}
          onSignedIn={signedIn}
        />
      );
    }
    switch (who.state) {
      case 'in':
        return (
          <WithPeople key={who.who.id} who={who.who}>
            {props.children}
          </WithPeople>
        );
      case 'out':
        return <Door why={who.why} cameBack={who.cameBack} onSignedIn={signedIn} />;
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
      <SignedOutContext value={signedOut}>
        <OwnSessionContext value={ownSession}>
          <LeaveToContext value={props.leaveTo}>{page()}</LeaveToContext>
        </OwnSessionContext>
      </SignedOutContext>
    </ServerContext>
  );
}

function WithPeople(props: {
  readonly who: WhoIsSignedIn;
  readonly children: ReactNode;
}): ReactElement {
  const people = useAnswer(ROUTES.people, {});
  const messages = useUnread();
  if (people.state === 'there') {
    return (
      <AccountContext
        value={{
          ...{ who: props.who, ...people.answer, ...messages },
          peopleChanged: () => void people.again(),
        }}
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
      {people.state === 'failed' ? <SignOut /> : null}
    </DoorFrame>
  );
}
