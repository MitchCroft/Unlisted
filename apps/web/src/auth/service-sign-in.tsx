import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ROUTES, type Reason } from '@unlisted/core';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Buttons, Note, WithCode } from '../ui/index.js';
import { useLeaveTo } from './leave-to.js';
import { Refusal, type No } from './refusal.js';
import { texts } from './texts.js';
import { keepPlace } from './way-back.js';

/** How long the button stays off after the service was opened, in milliseconds. */
const WAITS_FOR_SERVICE = 10_000;

const GONE: ReadonlySet<Reason> = new Set([
  ...(['no-service', 'has-password', 'not-connected', 'passwords-off'] as const),
]);

/** The button that leads to the sign-in service. Why it did not work stands right above it. */
export function ServiceSignIn(props: {
  /** What it is for: signing in, or something with the account of whoever is signed in. */
  readonly route?:
    typeof ROUTES.beginAtService | typeof ROUTES.beginToConnect | typeof ROUTES.beginFirstPassword;
  /** What whoever runs the app calls the service. */
  readonly name: string | undefined;
  readonly look: 'main' | 'plain';
  /** In place of the usual words. */
  readonly label: string | undefined;
  /** There is no service any more, or nothing for the account to go there for. */
  readonly onGone: () => Promise<void>;
}): ReactElement {
  const { name, look, label, onGone, route = ROUTES.beginAtService } = props;
  const server = useServer();
  const leaveTo = useLeaveTo();
  const { save, saving } = useSaving();
  const [no, setNo] = useState<No>();
  const service = texts.theService(name);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(waiting.current);
    },
    [],
  );

  const begin = () => {
    save(async () => {
      setNo(undefined);
      const sent = await server.send(route, {});
      if (sent.ok) {
        keepPlace();
        leaveTo(sent.answer.goTo);
        // The page is about to go. Another press would begin a second login, which ends the first. But the
        // browser stays if somebody stops it, or the service sends no page, and nothing tells the page so.
        return new Promise((done) => {
          waiting.current = setTimeout(() => {
            done(undefined);
          }, WAITS_FOR_SERVICE);
        });
      }
      if (sent.error?.reason !== undefined && GONE.has(sent.error.reason)) await onGone();
      else setNo(sent);
      return undefined;
    });
  };

  return (
    <>
      {no === undefined ? null : <WhyNot no={no} service={service} />}
      <Buttons>
        <Button icon="key" look={look} size="big" wide onClick={begin}>
          {saving ? texts.goingTo(service) : (label ?? texts.signInWith(name))}
        </Button>
      </Buttons>
    </>
  );
}

function WhyNot({ no, service }: { readonly no: No; readonly service: string }): ReactElement {
  const { reason, problemCode } = no.error ?? {};
  if (reason !== 'service-not-ready') return <Refusal no={no} signingIn={false} />;
  const title = texts.notReady(service);
  return (
    <Note
      kind="error"
      title={problemCode === undefined ? title : <WithCode sentence={title} code={problemCode} />}
    >
      <p>{texts.notReadyText}</p>
    </Note>
  );
}
