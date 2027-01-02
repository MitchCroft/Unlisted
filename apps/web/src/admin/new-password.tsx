import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ROUTES, type AccountAnswer, type NewLinkAnswer } from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { useSaving, useServer, type Again } from '../server/use-server.js';
import { useNow } from '../time/use-now.js';
import {
  AppLink,
  Button,
  Buttons,
  Note,
  Outcome,
  PlainList,
  Problem,
  Question,
  Section,
} from '../ui/index.js';
import { texts as accountTexts } from './accounts-texts.js';
import { LinkToPassOn } from './link-to-pass-on.js';
import { texts } from './new-password-texts.js';

/** One that was just made. Its link is only here, and gone with the page. */
interface Made extends NewLinkAnswer {
  readonly endsEarlier: boolean;
  /** The page could not load afterwards whether it is open. */
  readonly isUnsure: boolean;
}
type Came = { readonly done: string } | { readonly title: string; readonly text: string };

/** What the server says no to only when something has changed since the page was loaded. */
const OUT_OF_DATE: readonly (string | undefined)[] = [
  'account-not-active',
  'no-password',
  'passwords-off',
];

/**
 * An admin gives somebody who cannot sign in any more a link with which they choose a new password. Show it only
 * while people sign in with one.
 */
export function NewPassword(props: {
  readonly its: AccountAnswer;
  readonly isYou: boolean;
  readonly again: Again;
  /** The server says that whoever is signed in is no admin any more. */
  readonly onForbidden: () => Promise<void>;
}): ReactElement | null {
  const { its, isYou, again, onForbidden } = props;
  const { displayName: name, passwordLink } = its;
  const now = useNow();
  const server = useServer();
  const { saving, failure, save, forget } = useSaving();
  const [asking, setAsking] = useState<'make' | 'withdraw'>();
  const [made, setMade] = useState<Made>();
  const [came, setCame] = useState<Came>();
  /** An answer got lost, so nobody has seen a link that may be open now. */
  const [isLost, setIsLost] = useState(false);
  const news = useRef<HTMLDivElement>(null);
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (pressed > 0) news.current?.focus();
  }, [pressed]);

  const hasPassword = its.signsInWith.includes('password');
  const open =
    passwordLink !== undefined && new Date(passwordLink.endsAt) > now ? passwordLink : undefined;

  const ask = (what: 'make' | 'withdraw') => {
    forget();
    setCame(undefined);
    setIsLost(false);
    setAsking(what);
  };
  const make = () => {
    save(async () => {
      const sent = await server.send(ROUTES.makePasswordLink, { params: { account: its.id } });
      const { reason, statusCode } = sent.ok ? {} : (sent.error ?? {});
      if (statusCode === 403 && reason === undefined) await onForbidden();
      // Also after a no: it may have worked all the same, when only the answer got lost.
      const failed = await again();
      setAsking(undefined);
      setMade(
        sent.ok
          ? { ...sent.answer, endsEarlier: open !== undefined, isUnsure: failed !== undefined }
          : undefined,
      );
      if (sent.ok) return failed;
      setPressed((before) => before + 1);
      if (OUT_OF_DATE.includes(reason)) {
        setCame({ title: texts.notMade, text: texts.notMadeText });
        return failed;
      }
      setIsLost(true);
      return sent.failure;
    });
  };
  const withdraw = (link: string) => {
    save(async () => {
      const sent = await server.send(ROUTES.withdrawPasswordLink, { params: { link } });
      const { statusCode } = sent.ok ? {} : (sent.error ?? {});
      if (statusCode === 403) await onForbidden();
      const isGone = statusCode === 404;
      if (sent.ok || isGone) setMade(undefined);
      const failed = await again();
      setAsking(undefined);
      setPressed((before) => before + 1);
      if (!sent.ok && !isGone) return sent.failure;
      setCame(
        sent.ok
          ? { done: texts.isWithdrawn(name) }
          : { title: texts.wasGone(name), text: texts.wasGoneText },
      );
      return failed;
    });
  };

  const inside = () => {
    if (isYou) {
      const { before, link, after, unknown } = texts.own;
      return (
        <>
          <p>
            {before}
            <AppLink href={ACCOUNT}>{link}</AppLink>
            {after}
          </p>
          <p>{unknown}</p>
        </>
      );
    }
    if (!hasPassword) return <p>{texts.none(name)}</p>;
    if (its.status === 'disabled') return <p>{accountTexts.onFirst}</p>;
    return (
      <>
        <p>{open === undefined ? texts.text(name) : texts.open(open.endsAt, now)}</p>
        <Buttons>
          <Button
            disabled={saving}
            onClick={() => {
              ask('make');
            }}
          >
            {open === undefined ? texts.make : texts.makeNew}
          </Button>
          {open === undefined ? null : (
            <Button
              disabled={saving}
              onClick={() => {
                ask('withdraw');
              }}
            >
              {texts.withdraw}
            </Button>
          )}
        </Buttons>
      </>
    );
  };

  // It goes with the link, for example when the account is switched off.
  const shown = made?.isUnsure === true || made?.id === passwordLink?.id ? made : undefined;
  if (isYou && !hasPassword) return null;
  return (
    <Section title={texts.title}>
      <div ref={news} tabIndex={-1}>
        <Outcome>{came !== undefined && 'done' in came ? came.done : undefined}</Outcome>
        {came !== undefined && 'title' in came ? (
          <Note kind="warning" title={came.title}>
            {came.text}
          </Note>
        ) : null}
        {failure === undefined ? null : (
          <Problem failure={failure}>{isLost ? texts.lost : undefined}</Problem>
        )}
      </div>
      {inside()}
      {shown === undefined ? null : (
        <LinkToPassOn
          key={shown.id}
          made={shown}
          whom={name}
          points={[texts.whoeverHasIt(name), ...(shown.endsEarlier ? [texts.earlierEnds] : [])]}
        />
      )}
      {asking === 'make' ? (
        <Question
          title={texts.question(name)}
          yes={texts.yes}
          no={texts.cancel}
          busy={saving}
          onYes={make}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          <Note kind="warning" title={texts.risk}>
            {texts.riskText(name, its.role === 'admin')}
          </Note>
          <PlainList points={texts.points(name, open !== undefined)} />
        </Question>
      ) : null}
      {asking === 'withdraw' && passwordLink !== undefined ? (
        <Question
          title={texts.withdrawQuestion(name)}
          yes={texts.yesWithdraw}
          no={texts.cancel}
          busy={saving}
          onYes={() => {
            withdraw(passwordLink.id);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          <PlainList points={texts.withdrawPoints(name)} />
        </Question>
      ) : null}
    </Section>
  );
}
