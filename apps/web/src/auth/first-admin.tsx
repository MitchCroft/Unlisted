import { useState, type ReactElement, type ReactNode } from 'react';
import {
  LONGEST_SETUP_CODE,
  ROUTES,
  Secret,
  checkNewLogin,
  withoutFieldName,
  type AccountField,
  type FieldProblem,
} from '@unlisted/core';
import { START_CHECK } from '../navigation/places.js';
import { useSaving, useServer } from '../server/use-server.js';
import {
  Button,
  Buttons,
  Checkbox,
  Command,
  Details,
  DoorSteps,
  Note,
  TextField,
} from '../ui/index.js';
import { DoorPage } from './door-page.js';
import { useFocusOnWrong } from './focus-wrong.js';
import { Refusal, type No } from './refusal.js';
import { texts } from './texts.js';

type Errors = Readonly<Partial<Record<AccountField, string>>>;

/**
 * Makes the first admin, with the code that only whoever runs the app can read. The server looks at the code
 * together with the account, so a wrong one shows at the end, and leads back to the first step.
 */
export function FirstAdmin(props: {
  /** Another way to become the first admin, below the code. */
  readonly otherWay: ReactNode;
  /** For whoever can also just sign in. */
  readonly onBack: (() => void) | undefined;
  readonly onSignedIn: (email: string) => Promise<void>;
  /** The account is there, and signing in did not work. */
  readonly onMade: (email: string) => Promise<void>;
  /** There is an admin already. */
  readonly onTaken: () => Promise<void>;
}): ReactElement {
  const server = useServer();
  const { save, saving } = useSaving();
  const [step, setStep] = useState<0 | 1>(0);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isShown, setShown] = useState(false);
  const [codeError, setCodeError] = useState<{ readonly text: string }>();
  const [errors, setErrors] = useState<Errors>();
  const [no, setNo] = useState<No>();
  /** The address of which the server has said that there is an account. A yes is for this one only. */
  const [known, setKnown] = useState<string>();
  const isSecond = known === email;
  const form = useFocusOnWrong(step === 0 ? codeError : errors);
  const aside = <DoorSteps name={texts.firstStart} steps={texts.steps} current={step} />;

  const goOn = () => {
    const typed = code.trim();
    // The server would not even look at one that is too long, such as the whole line of the log.
    const isTooLong = Array.from(typed).length > LONGEST_SETUP_CODE;
    const wrong = typed === '' ? texts.noCode : isTooLong ? texts.wrongCode : undefined;
    setCodeError(wrong === undefined ? undefined : { text: wrong });
    if (wrong === undefined) setStep(1);
  };
  const backToCode = () => {
    setNo(undefined);
    setStep(0);
  };

  const make = () => {
    setNo(undefined);
    // The same rules as in the server, so that nobody waits for an answer to a password that is too short.
    if (password === '') {
      setErrors({ ...check(name, email, 'nothing'), password: texts.noPassword });
      return;
    }
    const wrong = check(name, email, password);
    setErrors(wrong);
    if (wrong !== undefined) return;
    save(async () => {
      const login = { email, password };
      const sent = await server.send(ROUTES.makeFirstAdmin, {
        body: {
          ...{ code: code.trim(), displayName: name, ...login },
          ...(isSecond ? { evenIfSecond: true } : {}),
        },
      });
      if (sent.ok) {
        // Whoever makes the first account sees the check next, also when they have to sign in once more.
        window.history.replaceState(null, '', START_CHECK);
        const signedIn = await server.send(ROUTES.signIn, { body: login });
        await (signedIn.ok ? props.onSignedIn(email) : props.onMade(email));
        return undefined;
      }
      const { reason, problems = [] } = sent.error ?? {};
      const wrongFields = errorsFrom(problems);
      if (reason === 'nothing-to-set-up') await props.onTaken();
      else if (reason === 'will-be-second-account') setKnown(email);
      else if (reason === 'wrong-code' || problems.some(({ field }) => field === 'code')) {
        setCodeError({ text: texts.wrongCode });
        setStep(0);
      } else if (Object.keys(wrongFields).length > 0) setErrors(wrongFields);
      else setNo(sent);
      return undefined;
    });
  };

  if (step === 0) {
    return (
      <DoorPage key="code" title={texts.welcome} lead={texts.welcomeText} aside={aside}>
        <form
          ref={form}
          method="post"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            goOn();
          }}
        >
          <TextField
            label={texts.code}
            hint={texts.codeHint}
            exact
            value={code}
            onChange={setCode}
            error={codeError?.text}
          />
          <Details summary={texts.where} boxed open={codeError?.text === texts.wrongCode}>
            <p>{texts.whereText}</p>
            <Command>{texts.command}</Command>
            <p>{texts.whereLast}</p>
            <p>{texts.whereChosen}</p>
          </Details>
          <Buttons>
            <Button type="submit" look="main" size="big">
              {texts.goOn}
            </Button>
            {props.onBack === undefined ? null : (
              <Button look="link" onClick={props.onBack}>
                {texts.backToSignIn}
              </Button>
            )}
          </Buttons>
        </form>
        {props.otherWay}
      </DoorPage>
    );
  }
  return (
    <DoorPage key="account" title={texts.account} lead={texts.yourAccountText} aside={aside}>
      {no === undefined ? null : <Refusal no={no} signingIn={false} />}
      <form
        ref={form}
        method="post"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          make();
        }}
      >
        <TextField
          label={texts.name}
          hint={texts.nameHint}
          autoComplete="name"
          value={name}
          onChange={setName}
          error={errors?.displayName}
        />
        <TextField
          label={texts.email}
          hint={texts.emailHint}
          type="email"
          autoComplete="username"
          value={email}
          onChange={setEmail}
          error={errors?.email}
        />
        <TextField
          label={texts.password}
          hint={texts.passwordHint}
          below={texts.passwordBelow}
          type={isShown ? 'text' : 'password'}
          exact
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          error={errors?.password}
        />
        <Checkbox label={texts.show} checked={isShown} onChange={setShown} />
        {isSecond ? (
          <Note kind="warning" title={texts.secondAccount}>
            <p>{texts.secondAccountText}</p>
            <p>{texts.secondAccountWhen}</p>
          </Note>
        ) : null}
        <Buttons>
          <Button type="submit" look="main" size="big">
            {saving ? texts.making : isSecond ? texts.makeSecond : texts.make}
          </Button>
          <Button look="link" onClick={backToCode}>
            {texts.backToCode}
          </Button>
        </Buttons>
      </form>
    </DoorPage>
  );
}

function check(displayName: string, email: string, password: string): Errors | undefined {
  const checked = checkNewLogin({ displayName, email, password: new Secret(password) });
  return checked.ok ? undefined : errorsFrom(checked.problems);
}

const FIELDS: readonly string[] = [
  'displayName',
  'email',
  'password',
] satisfies readonly AccountField[];

/** The first one for each field. Its name stands above it already. */
const errorsFrom = (problems: readonly FieldProblem[]): Errors =>
  Object.fromEntries(
    problems
      .filter(({ field }) => FIELDS.includes(field))
      .reverse()
      .map(({ field, message }) => [field, withoutFieldName(message)]),
  );
