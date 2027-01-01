import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useSaving } from '../server/use-server.js';
import { Button, Buttons, Note, TextField, WithCode } from '../ui/index.js';
import { useFocusOnWrong } from './focus-wrong.js';
import { Refusal, type No } from './refusal.js';
import { texts } from './texts.js';

/** Asks somebody for the password of their account, for something that it does not do by itself. */
export function PasswordForm(props: {
  readonly button: string;
  /** In place of `button` while it is being sent. */
  readonly busy: string;
  /** What the service is called, for the sentences that say why not. */
  readonly service: string;
  /**
   * Sends it. Gives the refusal if it did not work, `asks` if the page asks something first and the same
   * password counts for the next press, and nothing if the form is done with.
   */
  readonly send: (password: string) => Promise<No | 'asks' | undefined>;
  /** Above the field. */
  readonly above?: ReactNode;
  /** The form has just taken the place of a button, and the keys go on in it. */
  readonly takesFocus?: boolean;
  /** More buttons beside this one. */
  readonly children?: ReactNode;
}): ReactElement {
  const { save, saving } = useSaving();
  const [password, setPassword] = useState('');
  const [no, setNo] = useState<No>();
  const [missing, setMissing] = useState<object>();
  const form = useFocusOnWrong(missing);
  const { takesFocus = false } = props;
  const focusOnField = useCallback(() => {
    form.current?.querySelector<HTMLElement>('[type="password"]')?.focus();
  }, [form]);
  useEffect(() => {
    if (takesFocus) focusOnField();
  }, [takesFocus, focusOnField]);

  const send = () => {
    setMissing(password === '' ? {} : undefined);
    if (password === '') return;
    save(async () => {
      setNo(undefined);
      const said = await props.send(password);
      if (said === 'asks') return undefined;
      // Nobody sees what they typed, so whoever tries again types it anew.
      setPassword('');
      if (said === undefined) return undefined;
      focusOnField();
      setNo(said);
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
        send();
      }}
    >
      {no === undefined ? props.above : <WhyNot no={no} service={props.service} />}
      <TextField
        label={texts.passwordHere}
        hint={texts.passwordHereHint}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        error={missing === undefined ? undefined : texts.noPassword}
      />
      <Buttons>
        <Button type="submit" look="main">
          {saving ? props.busy : props.button}
        </Button>
        {props.children}
      </Buttons>
    </form>
  );
}

function WhyNot({ no, service }: { readonly no: No; readonly service: string }): ReactElement {
  const said = explain(no, service);
  if (said === undefined) return <Refusal no={no} signingIn={false} />;
  const { title, text } = said;
  const code = no.error?.problemCode;
  return (
    <Note
      kind="error"
      title={code === undefined ? title : <WithCode sentence={title} code={code} />}
    >
      <p>{text}</p>
    </Note>
  );
}

function explain(
  { error }: No,
  service: string,
): { readonly title: string; readonly text: string } | undefined {
  // The server gives a 400 for what is too long to be right.
  if (error?.statusCode === 400) return { title: texts.notIt, text: texts.notItText };
  switch (error?.reason) {
    case 'wrong-password':
      return { title: texts.notIt, text: texts.notItText };
    case 'person-has-account':
      return { title: texts.hasAnother(service), text: texts.hasAnotherText(service) };
    case 'account-has-service':
      return { title: texts.hasSomebody(service), text: texts.hasSomebodyText };
    case 'not-let-in':
      return { title: texts.notLetIn(service), text: texts.notLetInText };
    case 'no-other-way':
      return { title: texts.onlyWay(service), text: texts.onlyWayText };
    default:
      return undefined;
  }
}
