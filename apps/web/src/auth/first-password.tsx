import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ROUTES, withoutFieldName, type OwnServiceAnswer, type Reason } from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { useSaving, useServer, type Again } from '../server/use-server.js';
import { Button, Buttons, Checkbox, Note, Section, TextField, WithCode } from '../ui/index.js';
import { DidNotWork } from './did-not-work.js';
import { useFocusOnWrong } from './focus-wrong.js';
import { problemOf } from './own-password.js';
import { Refusal, type No } from './refusal.js';
import { ServiceSignIn } from './service-sign-in.js';
import { texts } from './texts.js';
import { useOwnSession } from './use-who.js';

type Next = NonNullable<NonNullable<OwnServiceAnswer['service']>['firstPassword']>;

/**
 * For an account from the sign-in service, which has no password. There is no old one to ask for, so its
 * owner signs in at the service once more, and then chooses one.
 */
export function FirstPassword(props: {
  readonly next: Next;
  /** What the service is called, in a sentence. */
  readonly service: string;
  readonly again: Again;
  /** There is one now, or none can be chosen any more. Says which, and shows the page as it is. */
  readonly onDone: (news: string) => Promise<void>;
}): ReactElement {
  const { next, service, again, onDone } = props;
  const { cameBack, seen, renewed } = useOwnSession();
  // Once, as in `WithService`.
  const [outcome, setOutcome] = useState(cameBack);
  useEffect(seen, [seen]);
  const place = useRef<HTMLDivElement>(null);
  const isOutOfDate = async () => {
    await renewed();
    await onDone(texts.outOfDate);
  };
  return (
    <Section title={texts.ownPassword}>
      <div ref={place} tabIndex={-1}>
        {outcome === undefined ? null : (
          <DidNotWork outcome={outcome} service={service} againText={texts.againToChoose} />
        )}
        {next === 'now' ? (
          <ChooseForm
            service={service}
            onChosen={async () => {
              // The page needs what came with the new session before anything else is pressed.
              await renewed();
              await onDone(texts.passwordSaved);
            }}
            onOver={async () => {
              place.current?.focus();
              setOutcome('again');
              await again();
            }}
            onOutOfDate={isOutOfDate}
          />
        ) : (
          <>
            <p>{texts.noneYet(service)}</p>
            <p>{texts.signInForIt(service)}</p>
            <ServiceSignIn
              name={service}
              route={ROUTES.beginFirstPassword}
              look="plain"
              label={texts.choose}
              onGone={isOutOfDate}
            />
          </>
        )}
      </div>
    </Section>
  );
}

const OUT_OF_DATE: ReadonlySet<Reason> = new Set([
  ...(['has-password', 'not-connected', 'passwords-off', 'no-service'] as const),
]);

function ChooseForm(props: {
  readonly service: string;
  readonly onChosen: () => Promise<void>;
  readonly onOver: () => Promise<void>;
  readonly onOutOfDate: () => Promise<void>;
}): ReactElement {
  const { service, onChosen, onOver, onOutOfDate } = props;
  const { email } = useAccount().who;
  const server = useServer();
  const { save, saving } = useSaving();
  const [password, setPassword] = useState('');
  const [isShown, setShown] = useState(false);
  const [wrong, setWrong] = useState<{ readonly why: string }>();
  const [no, setNo] = useState<No>();
  const form = useFocusOnWrong(wrong);

  const choose = () => {
    setNo(undefined);
    const problem = problemOf(password);
    setWrong(problem === undefined ? undefined : { why: problem });
    if (problem !== undefined) return;
    save(async () => {
      const sent = await server.send(ROUTES.chooseFirstPassword, { body: { password } });
      if (sent.ok) {
        await onChosen();
        return undefined;
      }
      const { problems, reason } = sent.error ?? {};
      const [found] = problems ?? [];
      if (found !== undefined) setWrong({ why: withoutFieldName(found.message) });
      else if (reason === 'sign-in-again') await onOver();
      else if (reason !== undefined && OUT_OF_DATE.has(reason)) await onOutOfDate();
      else setNo(sent);
      return undefined;
    });
  };
  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        choose();
      }}
    >
      {no === undefined ? <p>{texts.chooseNow(service)}</p> : <WhyNot no={no} />}
      {/* Nobody sees it. It tells a password manager whose password this is. */}
      <input hidden type="text" autoComplete="username" value={email} readOnly />
      <TextField
        label={texts.firstPassword}
        hint={texts.firstPasswordHint(service)}
        below={texts.passwordBelow}
        type={isShown ? 'text' : 'password'}
        exact
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        error={wrong?.why}
      />
      <Checkbox label={texts.show} checked={isShown} onChange={setShown} />
      <Buttons>
        <Button type="submit" look="main">
          {saving ? texts.savingPassword : texts.savePassword}
        </Button>
      </Buttons>
    </form>
  );
}

function WhyNot({ no }: { readonly no: No }): ReactElement {
  const { reason, problemCode = 'SIGNIN-17' } = no.error ?? {};
  if (reason !== 'address-taken') return <Refusal no={no} signingIn={false} />;
  return (
    <Note kind="error" title={<WithCode sentence={texts.hasYourAddress} code={problemCode} />}>
      <p>{texts.hasYourAddressText}</p>
    </Note>
  );
}
