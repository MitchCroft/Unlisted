import { useState, type ReactElement } from 'react';
import { ROUTES, isSameMachine, type Door as AboutTheDoor } from '@unlisted/core';
import { useAnswer, type Again } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { DoorFrame, Note } from '../ui/index.js';
import { DoorPage } from './door-page.js';
import { FirstAdmin } from './first-admin.js';
import { SignIn } from './sign-in.js';
import { texts } from './texts.js';
import type { WhyOut } from './use-who.js';

interface DoorProps {
  readonly why: WhyOut;
  readonly onSignedIn: () => Promise<void>;
}

/**
 * What stands in front of the app while nobody is signed in. **The address stays as it is,** so signing in
 * leads back to it. No part of an address says where to go afterwards, so no link can lead anybody away.
 */
export function Door(props: DoorProps): ReactElement {
  const door = useAnswer(ROUTES.door, {});
  if (door.state === 'there') {
    return <OpenDoor {...props} door={door.answer} askAgain={door.again} />;
  }
  return (
    <DoorFrame>
      <WhenLoaded from={door} what={texts.theWayIn}>
        {() => null}
      </WhenLoaded>
    </DoorFrame>
  );
}

function OpenDoor(
  props: DoorProps & { readonly door: AboutTheDoor; readonly askAgain: Again },
): ReactElement {
  const { door, askAgain, why, onSignedIn } = props;
  const [first, setFirst] = useState<{ readonly why: 'made' | 'taken'; readonly email?: string }>();

  if (door.needsHttps && window.location.protocol === 'http:') {
    const { origin, hostname } = window.location;
    // What goes to this computer itself is in no network. The server takes no password there all the same.
    const [title, lead] = isSameMachine(hostname.replace(/^\[|\]$/g, ''))
      ? [texts.elsewhere, texts.needsHttpsText(origin)]
      : [texts.notSafe, texts.notSafeText(origin)];
    return (
      <DoorPage title={title} lead={lead}>
        <p>{texts.notSafeAsk}</p>
      </DoorPage>
    );
  }
  if (!door.takesPasswords) return <DoorPage title={texts.off} lead={texts.offText} />;
  // What happened here counts also when the server cannot be asked again.
  if (door.needsFirstAdmin && first === undefined) {
    return (
      <FirstAdmin
        onSignedIn={async (email) => {
          await onSignedIn();
          // Still here if the browser has kept nothing. The account is there, whatever `door` said before.
          setFirst({ why: 'made', email });
        }}
        onMade={async (email) => {
          setFirst({ why: 'made', email });
          await askAgain();
        }}
        onTaken={async () => {
          setFirst({ why: 'taken' });
          await askAgain();
        }}
      />
    );
  }
  return (
    <SignIn
      why={<Why why={why === 'not-kept' ? why : (first?.why ?? why)} />}
      email={first?.email}
      onSignedIn={onSignedIn}
      onChanged={askAgain}
    />
  );
}

const NOTES = {
  ended: { kind: 'stopped', title: texts.ended, text: texts.endedText },
  left: { kind: 'done', title: texts.left, text: texts.leftText },
  'not-kept': { kind: 'warning', title: texts.notKept, text: texts.notKeptText },
  made: { kind: 'done', title: texts.made, text: texts.madeText },
  taken: { kind: 'stopped', title: texts.taken, text: texts.takenText },
} as const;

function Why({ why }: { readonly why: WhyOut | 'made' | 'taken' }): ReactElement | null {
  if (why === 'not-yet') return null;
  const { kind, title, text } = NOTES[why];
  return (
    <Note kind={kind} title={title}>
      <p>{text}</p>
    </Note>
  );
}
