import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ROUTES, type OwnServiceAnswer } from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { useAnswer, useServer, type Again } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { Button, Buttons, Outcome, Section } from '../ui/index.js';
import { ConnectForm } from './connect-form.js';
import { DidNotWork } from './did-not-work.js';
import { FirstPassword } from './first-password.js';
import { PasswordForm } from './password-form.js';
import { ServiceSignIn } from './service-sign-in.js';
import { texts } from './texts.js';
import { useOwnSession } from './use-who.js';

type Service = NonNullable<OwnServiceAnswer['service']>;

/** How somebody signs in to their own account, and what it has to do with the sign-in service. */
export function OwnService(): ReactElement {
  const own = useAnswer(ROUTES.ownService, {});
  const [said, setSaid] = useState<string>();
  const place = useRef<HTMLDivElement>(null);
  return (
    <WhenLoaded from={own} what={texts.howYouSignInWhat}>
      {({ service }) => (
        <>
          <Section title={texts.howYouSignIn}>
            <div ref={place} tabIndex={-1}>
              <Outcome>{said}</Outcome>
              <p>{waysOf(service)}</p>
            </div>
          </Section>
          {service !== undefined && own.state === 'there' ? (
            <WithService service={service} again={own.again} />
          ) : null}
          {service?.firstPassword !== undefined && own.state === 'there' ? (
            <FirstPassword
              next={service.firstPassword}
              service={texts.theService(service.name)}
              again={own.again}
              onDone={async (news) => {
                // This part goes away, and the keys have to go on from here.
                place.current?.focus();
                await own.again();
                setSaid(news);
              }}
            />
          ) : null}
        </>
      )}
    </WhenLoaded>
  );
}

function waysOf(service: Service | undefined): string {
  if (service?.connectedWith === undefined) return texts.withPassword;
  const name = texts.theService(service.name);
  if (service.canDisconnect) return texts.withBoth(name);
  // They can choose a password here, so nothing is said about the one that they have there.
  return service.firstPassword === undefined
    ? texts.withServiceOnly(name)
    : texts.withService(name);
}

function WithService(props: { readonly service: Service; readonly again: Again }): ReactElement {
  const { service, again } = props;
  const { connectedWith, waits, firstPassword } = service;
  const { cameBack, seen } = useOwnSession();
  // Once: whoever comes to this page again later has not just come from the service.
  const [outcome, setOutcome] = useState(cameBack);
  useEffect(seen, [seen]);
  const [said, setSaid] = useState<string>();
  const place = useRef<HTMLDivElement>(null);
  /** What had the focus goes away, and the keys have to go on from here. */
  const stayHere = () => {
    place.current?.focus();
  };
  const name = texts.theService(service.name);

  const connect = (label: string, look: 'main' | 'plain') => (
    <ServiceSignIn
      name={service.name}
      route={ROUTES.beginToConnect}
      look={look}
      label={label}
      onGone={async () => {
        await again();
      }}
    />
  );
  const part = () => {
    if (connectedWith !== undefined) {
      return (
        <Connected
          service={service}
          onDisconnected={async () => {
            stayHere();
            await again();
            setSaid(texts.nowDisconnected(name));
          }}
          onCancel={stayHere}
          again={again}
        />
      );
    }
    if (waits !== undefined) {
      return (
        <>
          <IsThisYou waits={waits} service={name} />
          <ConnectForm
            route={ROUTES.connectOwn}
            service={name}
            button={texts.connect}
            onConnected={async () => {
              stayHere();
              setOutcome(undefined);
              await again();
              setSaid(texts.nowConnected(name));
            }}
            onOver={() => {
              stayHere();
              setOutcome('again');
              void again();
            }}
          />
          {connect(texts.useAnother, 'plain')}
        </>
      );
    }
    return (
      <>
        <p>{texts.notConnected(name)}</p>
        {connect(texts.connectWith(service.name), 'plain')}
      </>
    );
  };
  return (
    <Section title={texts.accountAt(name)}>
      <div ref={place} tabIndex={-1}>
        {/* Somebody who can choose a first password was there for that. */}
        {outcome === undefined || firstPassword !== undefined ? null : (
          <DidNotWork outcome={outcome} service={name} againText={texts.againToConnect} />
        )}
        <Outcome>{said}</Outcome>
        {part()}
      </div>
    </Section>
  );
}

/** Whoever has used the service last in this browser can be somebody else. */
function IsThisYou(props: {
  readonly waits: NonNullable<Service['waits']>;
  readonly service: string;
}): ReactElement {
  const { waits, service } = props;
  const { email } = useAccount().who;
  const isOther = waits.email.toLowerCase() !== email.toLowerCase();
  return (
    <>
      <p>{texts.whoThere(service, waits.displayName, waits.email)}</p>
      <p>
        {texts.isThisYou(service)}
        {isOther ? ` ${texts.otherAddress}` : null}
      </p>
    </>
  );
}

function Connected(props: {
  readonly service: Service;
  readonly onDisconnected: () => Promise<void>;
  readonly onCancel: () => void;
  readonly again: Again;
}): ReactElement {
  const { service, onDisconnected, onCancel, again } = props;
  const { connectedWith, canDisconnect } = service;
  const server = useServer();
  const { renewed } = useOwnSession();
  const [isAsking, setIsAsking] = useState(false);
  const name = texts.theService(service.name);
  const connected = <p>{texts.connectedWith(connectedWith?.email ?? '')}</p>;
  if (!canDisconnect) {
    return (
      <>
        {connected}
        <p>
          {texts.onlyWay(name)}
          {service.firstPassword === undefined ? null : ` ${texts.chooseFirst}`}
        </p>
      </>
    );
  }
  return (
    <>
      {connected}
      {isAsking ? (
        <PasswordForm
          button={texts.disconnect}
          busy={texts.disconnecting}
          takesFocus
          service={name}
          above={<p>{texts.disconnectText(name)}</p>}
          send={async (password) => {
            const sent = await server.send(ROUTES.disconnectOwn, { body: { password } });
            if (!sent.ok) {
              // Passwords were switched off in the meantime, so the page has to look different.
              if (sent.error?.reason === 'no-other-way') await again();
              return sent;
            }
            await renewed();
            await onDisconnected();
            return undefined;
          }}
        >
          <Button
            onClick={() => {
              onCancel();
              setIsAsking(false);
            }}
          >
            {texts.cancel}
          </Button>
        </PasswordForm>
      ) : (
        <Buttons>
          <Button
            onClick={() => {
              setIsAsking(true);
            }}
          >
            {texts.disconnectFrom(service.name)}
          </Button>
        </Buttons>
      )}
    </>
  );
}
