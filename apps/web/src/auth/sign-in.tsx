import { useState, type ReactElement, type ReactNode } from 'react';
import { ROUTES } from '@unlisted/core';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Buttons, TextField } from '../ui/index.js';
import { DoorPage } from './door-page.js';
import { useFocusOnWrong } from './focus-wrong.js';
import { Refusal, type No } from './refusal.js';
import { texts } from './texts.js';

const NO_HINT = { noneBecause: 'Everybody knows it.' } as const;

/**
 * What is typed here is only in the memory of this page. The fields have no names, so that the browser could
 * put nothing into the address if it ever sent the form itself.
 */
export function SignIn(props: {
  /** Why somebody is here, until they try. */
  readonly why: ReactNode;
  readonly email?: string | undefined;
  readonly onSignedIn: () => Promise<void>;
  /** The server does not take passwords any more. */
  readonly onOff: () => Promise<void>;
  /** Other ways to sign in, below the form. */
  readonly children: ReactNode;
}): ReactElement {
  const server = useServer();
  const { save, saving } = useSaving();
  const [email, setEmail] = useState(props.email ?? '');
  const [password, setPassword] = useState('');
  const [no, setNo] = useState<No>();
  const [missing, setMissing] = useState<{ readonly email: boolean; readonly password: boolean }>();
  const form = useFocusOnWrong(missing);

  const signIn = () => {
    const isEmpty = { email: email.trim() === '', password: password === '' };
    const canAsk = !isEmpty.email && !isEmpty.password;
    setMissing(canAsk ? undefined : isEmpty);
    if (!canAsk) return;
    save(async () => {
      setNo(undefined);
      const sent = await server.send(ROUTES.signIn, { body: { email, password } });
      if (sent.ok) {
        await props.onSignedIn();
        return undefined;
      }
      // Nobody sees what they typed, so whoever tries again types it anew.
      setPassword('');
      form.current?.querySelector<HTMLElement>('[type="password"]')?.focus();
      setNo(sent);
      if (sent.error?.reason === 'passwords-off') await props.onOff();
      return undefined;
    });
  };

  return (
    <DoorPage title={texts.signIn}>
      {no === undefined ? props.why : <Refusal no={no} signingIn />}
      <form
        ref={form}
        method="post"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          signIn();
        }}
      >
        <TextField
          label={texts.email}
          hint={NO_HINT}
          type="email"
          autoComplete="username"
          value={email}
          onChange={setEmail}
          error={missing?.email === true ? texts.noEmail : undefined}
        />
        <TextField
          label={texts.password}
          hint={NO_HINT}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          error={missing?.password === true ? texts.noPassword : undefined}
        />
        <Buttons>
          <Button type="submit" look="main" size="big" wide>
            {saving ? texts.signingIn : texts.signIn}
          </Button>
        </Buttons>
      </form>
      {props.children}
    </DoorPage>
  );
}
