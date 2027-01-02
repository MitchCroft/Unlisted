import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  LONGEST_LINK_TOKEN,
  ROUTES,
  Secret,
  checkNewLogin,
  loginNameOf,
  passwordProblems,
  withoutFieldName,
  type FieldProblem,
  type LinkLookedAt,
  type WhoIsSignedIn,
} from '@unlisted/core';
import { DoorPage } from '../auth/door-page.js';
import { useFocusOnWrong } from '../auth/focus-wrong.js';
import { Refusal, type No } from '../auth/refusal.js';
import { texts as authTexts } from '../auth/texts.js';
import { useSignedOut } from '../auth/use-who.js';
import { useAnswer, useSaving, useServer, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import {
  Button,
  Buttons,
  Checkbox,
  Details,
  DoorFrame,
  Note,
  PlainList,
  TextField,
  WithCode,
} from '../ui/index.js';
import type { OpenedLink } from './link-in-address.js';
import { texts } from './texts.js';

interface LinkPageProps {
  /** Whoever is signed in in this browser, if anybody is. */
  readonly who: WhoIsSignedIn | undefined;
  /** Away from the link, without using it. */
  readonly onLeave: () => void;
  readonly onSignedIn: () => Promise<void>;
}

/**
 * What somebody sees who opened a link, before the page to sign in and before the app. Opening it changes
 * nothing, because mail programs open links by themselves. Only the button does.
 */
export function LinkPage(props: LinkPageProps & { readonly link: OpenedLink }): ReactElement {
  const { token } = props.link;
  if (token !== undefined) return <WithToken {...props} token={token} />;
  return <Ended title={texts.again} lead={texts.againText} {...props} leave={texts.toStart} />;
}

/** Why the link does nothing. */
type Over = 'link-over' | 'passwords-off' | 'address-has-account';

function WithToken(props: LinkPageProps & { readonly token: Secret }): ReactElement {
  const token = props.token.reveal();
  // The app never gives out one like that, and the server would only say that the request is wrong.
  const isNoLink = token.length > LONGEST_LINK_TOKEN;
  const looked = useAnswer(ROUTES.lookAtLink, isNoLink ? undefined : { body: { token } });
  const [over, setOver] = useState<Over | undefined>(isNoLink ? 'link-over' : undefined);
  const [isDone, setIsDone] = useState(false);
  const { who } = props;
  const its = looked.state === 'there' ? looked.answer : undefined;
  const email = its?.email ?? '';

  if (isDone) {
    const [title, lead] =
      its?.purpose === 'new-password'
        ? [texts.saved, texts.savedText(email)]
        : [texts.made, texts.madeText(email)];
    return (
      <Ended title={title} lead={lead} {...props}>
        {who === undefined ? null : <p>{texts.stillIn(who.displayName)}</p>}
      </Ended>
    );
  }
  const why = over ?? (looked.state === 'failed' ? overIn(looked) : undefined);
  if (why === 'passwords-off') {
    return <Ended title={texts.off} lead={texts.offText} {...props} />;
  }
  if (why === 'address-has-account') {
    return <Ended title={texts.hasAccount} lead={texts.hasAccountText(email)} {...props} />;
  }
  if (why === 'link-over') {
    return (
      <Ended title={texts.over} lead={texts.overText} {...props}>
        <Note isQuiet title={<WithCode sentence={texts.overAsk} code="SIGNIN-18" />}>
          <p>{texts.overHow}</p>
          <p>{texts.overUsed}</p>
        </Note>
      </Ended>
    );
  }
  if (its !== undefined) {
    return (
      <Choosing
        {...props}
        its={its}
        onOver={setOver}
        onDone={() => {
          setIsDone(true);
        }}
      />
    );
  }
  return <NotYet looked={looked} />;
}

/** While the server is asked, and when it has not said anything about the link. */
function NotYet({ looked }: { readonly looked: Loaded<LinkLookedAt> }): ReactElement {
  const place = useRef<HTMLDivElement>(null);
  return (
    <DoorFrame>
      <div ref={place} tabIndex={-1}>
        {looked.state === 'failed' && looked.error !== undefined ? (
          <>
            <Refusal no={{ ok: false, ...looked }} signingIn={false} />
            <Buttons>
              <Button
                onClick={() => {
                  // The button goes away, and the keys have to go on from here.
                  place.current?.focus();
                  void looked.again();
                }}
              >
                {texts.tryAgain}
              </Button>
            </Buttons>
          </>
        ) : (
          <WhenLoaded from={looked} what={texts.theLink}>
            {() => null}
          </WhenLoaded>
        )}
      </div>
    </DoorFrame>
  );
}

/** Undefined if the link may still work. */
function overIn({ error }: Pick<No, 'error'>): Over | undefined {
  const reason = error?.reason;
  return reason === 'link-over' || reason === 'passwords-off' || reason === 'address-has-account'
    ? reason
    : undefined;
}

/** A page with nothing to do but to go on. */
function Ended(
  props: LinkPageProps & {
    readonly title: string;
    readonly lead: string;
    readonly leave?: string;
    readonly children?: ReactNode;
  },
): ReactElement {
  const { who, title, lead, children, onLeave } = props;
  const leave = who === undefined ? (props.leave ?? texts.toSignIn) : texts.backToApp;
  return (
    <DoorPage key={title} title={title} lead={lead}>
      {children}
      <Buttons>
        <Button look="main" size="big" onClick={onLeave}>
          {leave}
        </Button>
      </Buttons>
    </DoorPage>
  );
}

const FIELDS = ['displayName', 'password'] as const;
type Field = (typeof FIELDS)[number];
type Errors = Readonly<Partial<Record<Field, string>>>;
const isField = (field: string): field is Field => FIELDS.some((each) => each === field);

/** The first one for each field. Its name stands above it already. */
const errorsFrom = (problems: readonly FieldProblem[]): Errors =>
  Object.fromEntries(
    problems
      .filter(({ field }) => isField(field))
      .reverse()
      .map(({ field, message }) => [field, withoutFieldName(message)]),
  );

/**
 * Somebody makes their own account, or chooses a new password for the one that they have. The fields have no
 * names, as on the page to sign in.
 */
function Choosing(
  props: LinkPageProps & {
    readonly token: Secret;
    readonly its: LinkLookedAt;
    readonly onOver: (why: Over) => void;
    /** The link has done what it is for, and nobody was signed in. */
    readonly onDone: () => void;
  },
): ReactElement {
  const { token, its, who, onLeave, onSignedIn, onOver, onDone } = props;
  const { email } = its;
  const isInvitation = its.purpose === 'invitation';
  const server = useServer();
  const signedOut = useSignedOut();
  const { save, saving } = useSaving();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [isShown, setShown] = useState(false);
  const [errors, setErrors] = useState<Errors>();
  const [no, setNo] = useState<No>();
  /** From here on, whoever is signed in is the one with the new account. */
  const [isIn, setIsIn] = useState(false);
  const form = useFocusOnWrong(errors);

  const send = () => {
    const typed = { token: token.reveal(), password };
    return isInvitation
      ? server.send(ROUTES.acceptInvitation, { body: { ...typed, displayName: name } })
      : server.send(ROUTES.usePasswordLink, { body: typed });
  };
  /** Nobody waits to get into an empty account of their own. */
  const signIn = async () => {
    const signedIn = await server.send(ROUTES.signIn, { body: { email, password } });
    if (!signedIn.ok) {
      onDone();
      return;
    }
    setIsIn(true);
    await onSignedIn();
    onLeave();
  };
  /** They sign in like everybody. If this browser was signed in with the same account, it is not any more. */
  const leaveOld = async () => {
    onDone();
    if (who === undefined) return;
    const asked = await server.send(ROUTES.whoIsSignedIn, {});
    if (!asked.ok && asked.error?.statusCode === 401) signedOut();
  };
  const go = () => {
    setNo(undefined);
    const wrong = isInvitation ? check(name, email, password) : checkPassword(password);
    setErrors(wrong);
    if (wrong !== undefined) return;
    save(async () => {
      const sent = await send();
      if (sent.ok) {
        await (isInvitation ? signIn() : leaveOld());
        return undefined;
      }
      const why = overIn(sent);
      const wrongFields = errorsFrom(sent.error?.problems ?? []);
      if (why !== undefined) onOver(why);
      else if (Object.keys(wrongFields).length > 0) setErrors(wrongFields);
      else setNo(sent);
      return undefined;
    });
  };

  return (
    <DoorPage
      title={isInvitation ? texts.invited : texts.newPassword}
      lead={isInvitation ? texts.invitedText : texts.newPasswordText(its.displayName, email)}
    >
      {who === undefined || isIn ? null : <AlreadyIn who={who} its={its} onLeave={onLeave} />}
      {isInvitation ? (
        <>
          <Details summary={texts.how} open>
            <PlainList points={texts.howPoints} />
          </Details>
          <p>{texts.yourAccountText}</p>
        </>
      ) : (
        <PlainList points={texts.newPasswordPoints} />
      )}
      {no === undefined ? null : <Refusal no={no} signingIn={false} />}
      <form
        ref={form}
        method="post"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          go();
        }}
      >
        <TextField
          label={authTexts.email}
          hint={isInvitation ? texts.emailHint : texts.emailStays}
          type="email"
          autoComplete="username"
          value={email}
          readOnly
        />
        {isInvitation ? (
          <TextField
            label={authTexts.name}
            hint={authTexts.nameHint}
            autoComplete="name"
            value={name}
            onChange={setName}
            error={errors?.displayName}
          />
        ) : null}
        <TextField
          label={isInvitation ? authTexts.password : texts.newPasswordField}
          hint={authTexts.passwordHint}
          below={authTexts.passwordBelow}
          type={isShown ? 'text' : 'password'}
          exact
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          error={errors?.password}
        />
        <Checkbox label={authTexts.show} checked={isShown} onChange={setShown} />
        <Buttons>
          <Button type="submit" look="main" size="big">
            {saving ? texts.saving[its.purpose] : texts.save[its.purpose]}
          </Button>
        </Buttons>
      </form>
    </DoorPage>
  );
}

/** What the link means for somebody who is signed in, before they use it. */
function AlreadyIn(props: {
  readonly who: WhoIsSignedIn;
  readonly its: LinkLookedAt;
  readonly onLeave: () => void;
}): ReactElement {
  const { who, its, onLeave } = props;
  const isTheirs =
    its.purpose === 'new-password' && loginNameOf(who.email) === loginNameOf(its.email);
  return (
    <Note
      kind="warning"
      isQuiet
      title={isTheirs ? texts.signedInWithIt : texts.signedInAs(who.displayName, who.email)}
      actions={<Button onClick={onLeave}>{texts.backToApp}</Button>}
    >
      {isTheirs ? (
        <p>{texts.signedInWithItText}</p>
      ) : (
        <>
          <p>
            {its.purpose === 'invitation'
              ? texts.signedInText(its.email)
              : texts.signedInOther(its.email)}
          </p>
          <p>{texts.signedInNotYou}</p>
        </>
      )}
    </Note>
  );
}

/** The same rules as in the server, so that nobody waits for an answer to a password that is too short. */
function check(displayName: string, email: string, password: string): Errors | undefined {
  // A secret cannot be empty, so a made-up one stands in for it.
  const checked = checkNewLogin({ displayName, email, password: new Secret(password || 'x') });
  return wrongIn(checked.ok ? [] : checked.problems, password);
}
const checkPassword = (password: string): Errors | undefined =>
  wrongIn(passwordProblems(new Secret(password || 'x')), password);

function wrongIn(problems: readonly FieldProblem[], password: string): Errors | undefined {
  const found = errorsFrom(problems);
  const wrong = password === '' ? { ...found, password: texts.noPassword } : found;
  return Object.keys(wrong).length === 0 ? undefined : wrong;
}
