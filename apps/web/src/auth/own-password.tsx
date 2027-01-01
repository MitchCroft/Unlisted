import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  ROUTES,
  Secret,
  passwordProblems,
  withoutFieldName,
  type PasswordChangeRequest,
} from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Buttons, Checkbox, Note, Outcome, Section, TextField } from '../ui/index.js';
import { useFocusOnWrong } from './focus-wrong.js';
import { Refusal, type No } from './refusal.js';
import { texts } from './texts.js';
import { useOwnSession } from './use-who.js';

type Errors = Readonly<Partial<Record<keyof PasswordChangeRequest, string>>>;

/** Only for an account that has a password, while people sign in with one. */
export function OwnPassword(): ReactElement {
  const { renewed } = useOwnSession();
  const [isChanging, setIsChanging] = useState(false);
  const [said, setSaid] = useState<string>();
  const place = useRef<HTMLDivElement>(null);
  /** What had the focus goes away, and the keys have to go on from here. */
  const close = () => {
    place.current?.focus();
    setIsChanging(false);
  };
  return (
    <Section title={texts.ownPassword}>
      <div ref={place} tabIndex={-1}>
        <Outcome>{said}</Outcome>
        {isChanging ? (
          <ChangeForm
            onChanged={async () => {
              // The page needs what came with the new session before anything else is pressed.
              await renewed();
              close();
              setSaid(texts.passwordChanged);
            }}
            onCancel={close}
          />
        ) : (
          <>
            {said === undefined ? <p>{texts.changePasswordText}</p> : null}
            <Buttons>
              <Button
                onClick={() => {
                  setSaid(undefined);
                  setIsChanging(true);
                }}
              >
                {texts.changeYourPassword}
              </Button>
            </Buttons>
          </>
        )}
      </div>
    </Section>
  );
}

function ChangeForm(props: {
  readonly onChanged: () => Promise<void>;
  readonly onCancel: () => void;
}): ReactElement {
  const { email } = useAccount().who;
  const server = useServer();
  const { save, saving } = useSaving();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isShown, setShown] = useState(false);
  const [errors, setErrors] = useState<Errors>();
  const [no, setNo] = useState<No>();
  const form = useFocusOnWrong(errors);
  // The form has just taken the place of a button, and the keys go on in it.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>(OLD_PASSWORD)?.focus();
  }, [form]);

  const change = () => {
    setNo(undefined);
    const wrong = check({ oldPassword, newPassword });
    setErrors(wrong);
    if (wrong !== undefined) return;
    save(async () => {
      const sent = await server.send(ROUTES.changePassword, { body: { oldPassword, newPassword } });
      if (sent.ok) {
        await props.onChanged();
        return undefined;
      }
      const problem = sent.error?.problems?.find(({ field }) => field === 'newPassword');
      if (problem !== undefined) {
        setErrors({ newPassword: withoutFieldName(problem.message) });
        return undefined;
      }
      // Whoever tries again types the old one anew. The new one stays, because it may well be right.
      setOldPassword('');
      form.current?.querySelector<HTMLElement>(OLD_PASSWORD)?.focus();
      setNo(sent);
      return undefined;
    });
  };
  const type = isShown ? 'text' : 'password';
  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        change();
      }}
    >
      {no === undefined ? <p>{texts.changeText}</p> : <WhyNot no={no} />}
      {/* Nobody sees it. It tells a password manager whose password this is. */}
      <input hidden type="text" autoComplete="username" value={email} readOnly />
      <TextField
        label={texts.oldPassword}
        hint={texts.oldPasswordHint}
        type={type}
        exact
        autoComplete="current-password"
        value={oldPassword}
        onChange={setOldPassword}
        error={errors?.oldPassword}
      />
      <TextField
        label={texts.newPassword}
        hint={texts.newPasswordHint}
        below={texts.passwordBelow}
        type={type}
        exact
        autoComplete="new-password"
        value={newPassword}
        onChange={setNewPassword}
        error={errors?.newPassword}
      />
      <Checkbox label={texts.showBoth} checked={isShown} onChange={setShown} />
      <Buttons>
        <Button type="submit" look="main">
          {saving ? texts.changing : texts.changeIt}
        </Button>
        <Button onClick={props.onCancel}>{texts.cancel}</Button>
      </Buttons>
    </form>
  );
}

const OLD_PASSWORD = '[autocomplete="current-password"]';

/** The same rules as in the server, so that nobody waits for an answer to a password that is too short. */
function check({ oldPassword, newPassword }: PasswordChangeRequest): Errors | undefined {
  const aboutNew = problemOf(newPassword);
  if (oldPassword !== '' && aboutNew === undefined) return undefined;
  return {
    ...(oldPassword === '' ? { oldPassword: texts.noOldPassword } : {}),
    ...(aboutNew === undefined ? {} : { newPassword: aboutNew }),
  };
}

/** What is wrong with a new password. */
export function problemOf(newPassword: string): string | undefined {
  if (newPassword === '') return texts.noNewPassword;
  const [problem] = passwordProblems(new Secret(newPassword));
  return problem && withoutFieldName(problem.message);
}

function WhyNot({ no }: { readonly no: No }): ReactElement {
  const said = explain(no);
  if (said === undefined) return <Refusal no={no} signingIn={false} />;
  return (
    <Note kind="error" title={said.title}>
      <p>{said.text}</p>
    </Note>
  );
}

function explain({ error }: No): { readonly title: string; readonly text: string } | undefined {
  // The server gives a 400 for what is too long to be right.
  if (error?.statusCode === 400) return { title: texts.notIt, text: texts.notItText };
  switch (error?.reason) {
    case 'wrong-password':
      return { title: texts.notIt, text: texts.notItText };
    case 'no-password':
      return { title: texts.noPasswordToChange, text: texts.noPasswordToChangeText };
    case 'passwords-off':
      return { title: texts.off, text: texts.offNothingChanged };
    default:
      return undefined;
  }
}
