import { useState, type ReactElement } from 'react';
import {
  ROUTES,
  isSameMachine,
  type Door as AboutTheDoor,
  type ServiceOutcome,
} from '@unlisted/core';
import { useAnswer, type Again } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { Button, DoorFrame, Note, Or } from '../ui/index.js';
import { CameBack } from './came-back.js';
import { DoorPage } from './door-page.js';
import { FirstAdmin } from './first-admin.js';
import { ServiceSignIn } from './service-sign-in.js';
import { SignIn } from './sign-in.js';
import { texts } from './texts.js';
import type { WhyOut } from './use-who.js';

interface DoorProps {
  readonly why: WhyOut;
  /** How a sign-in through the service ended that did not work. */
  readonly cameBack: ServiceOutcome | undefined;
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

/** What happened here, since the page was loaded. */
interface Since {
  readonly why: 'made' | 'taken' | 'off' | 'gone';
  readonly email?: string;
}

function OpenDoor(
  props: DoorProps & { readonly door: AboutTheDoor; readonly askAgain: Again },
): ReactElement {
  const { door, askAgain, why, onSignedIn } = props;
  const { service, takesPasswords } = door;
  const [since, setSince] = useState<Since>();
  const [cameBack, setCameBack] = useState(props.cameBack);
  const [hasCode, setHasCode] = useState(false);

  if (door.needsHttps && window.location.protocol === 'http:') {
    const { origin, hostname } = window.location;
    // What goes to this computer itself is in no network. The server takes no password there all the same.
    const isHere = isSameMachine(hostname.replace(/^\[|\]$/g, ''));
    const [title, lead] = takesPasswords
      ? isHere
        ? [texts.elsewhere, texts.needsHttpsText(origin)]
        : [texts.notSafe, texts.notSafeText(origin)]
      : isHere
        ? [texts.elsewhere, texts.needsHttpsForServiceText(origin)]
        : [texts.notSafeForService, texts.notSafeForServiceText(origin)];
    return (
      <DoorPage title={title} lead={lead}>
        <p>{texts.notSafeAsk}</p>
      </DoorPage>
    );
  }
  if (!takesPasswords && service === undefined) {
    return <DoorPage title={texts.off} lead={texts.offText} />;
  }

  const byService = (look: 'main' | 'plain', label?: string) =>
    service === undefined ? null : (
      <ServiceSignIn
        name={service.name}
        look={look}
        label={label}
        onGone={async () => {
          setCameBack(undefined);
          setSince({ why: 'gone' });
          await askAgain();
        }}
      />
    );
  if (cameBack !== undefined && service !== undefined) {
    return (
      <CameBack
        outcome={cameBack}
        door={door}
        byService={byService}
        onAnotherWay={() => {
          setCameBack(undefined);
        }}
        onConnected={async () => {
          await onSignedIn();
          // Still here if the browser has kept nothing.
          setCameBack(undefined);
        }}
      />
    );
  }

  const note = <Why why={why === 'not-kept' ? why : (since?.why ?? why)} service={service} />;
  if (!takesPasswords) {
    return (
      <DoorPage title={texts.signIn} lead={texts.useAccount(service?.name)}>
        {note}
        {byService('main')}
      </DoorPage>
    );
  }
  // What happened here counts also when the server cannot be asked again.
  const isMade = since?.why === 'made' || since?.why === 'taken';
  if ((door.needsFirstAdmin || (door.takesCode && hasCode)) && !isMade) {
    return (
      <FirstAdmin
        otherWay={
          door.needsFirstAdmin && service !== undefined ? (
            <>
              <Or>{texts.or}</Or>
              {byService('plain')}
              <p className="ui-below">{texts.adminByService(texts.theService(service.name))}</p>
            </>
          ) : undefined
        }
        onBack={
          door.needsFirstAdmin
            ? undefined
            : () => {
                setHasCode(false);
              }
        }
        onSignedIn={async (email) => {
          await onSignedIn();
          // Still here if the browser has kept nothing. The account is there, whatever `door` said before.
          setSince({ why: 'made', email });
        }}
        onMade={async (email) => {
          setSince({ why: 'made', email });
          await askAgain();
        }}
        onTaken={async () => {
          setSince({ why: 'taken' });
          await askAgain();
        }}
      />
    );
  }
  return (
    <SignIn
      why={note}
      email={since?.email}
      onSignedIn={onSignedIn}
      onOff={async () => {
        setSince({ why: 'off' });
        await askAgain();
      }}
    >
      {service === undefined ? null : (
        <>
          <Or>{texts.or}</Or>
          {byService('plain')}
        </>
      )}
      {door.takesCode ? (
        <Button
          look="link"
          onClick={() => {
            setHasCode(true);
          }}
        >
          {texts.haveCode}
        </Button>
      ) : null}
    </SignIn>
  );
}

const NOTES = {
  ended: { kind: 'stopped', title: texts.ended, text: texts.endedText },
  left: { kind: 'done', title: texts.left, text: texts.leftText },
  'left-there-too': { kind: 'done', title: texts.left, text: texts.leftText },
  'not-kept': { kind: 'warning', title: texts.notKept, text: texts.notKeptText },
  made: { kind: 'done', title: texts.made, text: texts.madeText },
  taken: { kind: 'stopped', title: texts.taken, text: texts.takenText },
  off: { kind: 'stopped', title: texts.off, text: texts.offText },
  gone: { kind: 'stopped', title: texts.serviceGone, text: texts.serviceGoneText },
} as const;

function Why(props: {
  readonly why: WhyOut | Since['why'];
  readonly service: AboutTheDoor['service'];
}): ReactElement | null {
  const { why, service } = props;
  if (why === 'not-yet') return null;
  const { kind, title, text } = NOTES[why];
  const name = service && texts.theService(service.name);
  return (
    <Note kind={kind} title={title}>
      <p>{why === 'off' && name !== undefined ? texts.offUseService(name) : text}</p>
      {why === 'left' && name !== undefined ? <p>{texts.leftAtService(name)}</p> : null}
      {why === 'left-there-too' && name !== undefined ? <p>{texts.leftThereToo(name)}</p> : null}
    </Note>
  );
}
