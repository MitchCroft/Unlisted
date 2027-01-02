import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  LONGEST_LINK_TOKEN,
  ROUTES,
  Secret,
  checkNewLogin,
  withoutFieldName,
  type FieldProblem,
  type LinkLookedAt,
  type WhoIsSignedIn,
} from '@unlisted/core';
import { DoorPage } from '../auth/door-page.js';
import { useFocusOnWrong } from '../auth/focus-wrong.js';
import { Refusal, type No } from '../auth/refusal.js';
import { texts as authTexts } from '../auth/texts.js';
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
  return (
    <Ended title={texts.again} lead={texts.againText} {...props} leave={texts.toStart}>
      <p>{texts.againHow}</p>
    </Ended>
  );
}

/** Why the link does nothing. */
type Over = 'link-over' | 'passwords-off' | 'address-has-account';

function WithToken(props: LinkPageProps & { readonly token: Secret }): ReactElement {
  const token = props.token.reveal();
  // The app never gives out one like that, and the server would only say that the request is wrong.
  const isNoLink = token.length > LONGEST_LINK_TOKEN;
  const looked = useAnswer(ROUTES.lookAtLink, isNoLink ? undefined : { body: { token } });
  const [over, setOver] = useState<Over | undefined>(isNoLink ? 'link-over' : undefined);
  const [isMade, setIsMade] = useState(false);
  const { who } = props;
  const email = looked.state === 'there' ? looked.answer.email : '';

  if (isMade) {
    return (
      <Ended title={texts.made} lead={texts.madeText(email)} {...props}>
        {who === undefined ? null : <p>{texts.madeOther(who.displayName)}</p>}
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
      <Ended title={texts.over} code="SIGNIN-18" lead={texts.overText} {...props}>
        <p>{texts.overAsk}</p>
        <p>{texts.overMade}</p>
      </Ended>
    );
  }
  if (looked.state === 'there') {
    return (
      <Invitation
        {...props}
        email={email}
        onOver={setOver}
        onMade={() => {
          setIsMade(true);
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
          <WhenLoaded from={looked} what={texts.theInvitation}>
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
    readonly code?: string;
    readonly leave?: string;
    readonly children?: ReactNode;
  },
): ReactElement {
  const { who, title, lead, code, children, onLeave } = props;
  const leave = who === undefined ? (props.leave ?? texts.toSignIn) : texts.backToApp;
  return (
    <DoorPage key={title} title={title} lead={code === undefined ? lead : undefined}>
      {code === undefined ? null : (
        <p>
          <WithCode sentence={lead} code={code} />
        </p>
      )}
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

/** Somebody makes their own account. The fields have no names, as on the page to sign in. */
function Invitation(
  props: LinkPageProps & {
    readonly token: Secret;
    readonly email: string;
    readonly onOver: (why: Over) => void;
    /** The account is there, and signing in did not work. */
    readonly onMade: () => void;
  },
): ReactElement {
  const { token, email, who, onLeave, onSignedIn, onOver, onMade } = props;
  const server = useServer();
  const { save, saving } = useSaving();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [isShown, setShown] = useState(false);
  const [errors, setErrors] = useState<Errors>();
  const [no, setNo] = useState<No>();
  /** From here on, whoever is signed in is the one with the new account. */
  const [isIn, setIsIn] = useState(false);
  const form = useFocusOnWrong(errors);

  const make = () => {
    setNo(undefined);
    const wrong = check(name, email, password);
    setErrors(wrong);
    if (wrong !== undefined) return;
    save(async () => {
      const sent = await server.send(ROUTES.acceptInvitation, {
        body: { token: token.reveal(), displayName: name, password },
      });
      if (sent.ok) {
        const signedIn = await server.send(ROUTES.signIn, { body: { email, password } });
        if (!signedIn.ok) {
          onMade();
          return undefined;
        }
        setIsIn(true);
        await onSignedIn();
        onLeave();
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
    <DoorPage title={texts.invited} lead={texts.invitedText}>
      {who === undefined || isIn ? null : (
        <Note
          kind="warning"
          isQuiet
          title={texts.signedInAs(who.displayName, who.email)}
          actions={<Button onClick={onLeave}>{texts.backToApp}</Button>}
        >
          <p>{texts.signedInText(email)}</p>
          <p>{texts.signedInNotYou}</p>
        </Note>
      )}
      <Details summary={texts.how} open>
        <PlainList points={texts.howPoints} />
      </Details>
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
          label={authTexts.email}
          hint={texts.emailHint}
          type="email"
          autoComplete="username"
          value={email}
          readOnly
        />
        <TextField
          label={authTexts.name}
          hint={authTexts.nameHint}
          autoComplete="name"
          value={name}
          onChange={setName}
          error={errors?.displayName}
        />
        <TextField
          label={authTexts.password}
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
            {saving ? texts.making : texts.make}
          </Button>
        </Buttons>
      </form>
    </DoorPage>
  );
}

/** The same rules as in the server, so that nobody waits for an answer to a password that is too short. */
function check(displayName: string, email: string, password: string): Errors | undefined {
  const isEmpty = password === '';
  // A secret cannot be empty, so a made-up one stands in for it.
  const checked = checkNewLogin({ displayName, email, password: new Secret(password || 'x') });
  const found = checked.ok ? {} : errorsFrom(checked.problems);
  const wrong = isEmpty ? { ...found, password: texts.noPassword } : found;
  return Object.keys(wrong).length === 0 ? undefined : wrong;
}
