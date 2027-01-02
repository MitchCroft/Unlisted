import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import {
  ROUTES,
  type InvitationAnswer,
  type InvitationsAnswer,
  type ListedInvitationAnswer,
} from '@unlisted/core';
import { useFocusOnWrong } from '../auth/focus-wrong.js';
import { useOwnSession } from '../auth/use-who.js';
import { useAccount } from '../navigation/account.js';
import { ACCOUNTS } from '../navigation/places.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useAnswer, useSaving, useServer, type Again } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { useNow } from '../time/use-now.js';
import {
  Button,
  Buttons,
  Columns,
  Empty,
  Note,
  Outcome,
  PageTitle,
  PlainList,
  Problem,
  Question,
  Row,
  Rows,
  Section,
  TextField,
  ToCopy,
} from '../ui/index.js';
import { texts } from './invitations-texts.js';

/** An admin invites somebody with a link that they pass on by hand, and sees which ones are still out. */
export function InvitationsPage(): ReactElement {
  const isAdmin = useAccount().who.role === 'admin';
  // The server refuses everybody else as well.
  const loaded = useAnswer(ROUTES.invitations, isAdmin ? {} : undefined);
  if (!isAdmin) return <UnknownPage />;
  return (
    <OwnFrame current={ACCOUNTS}>
      <Columns
        list={
          <>
            <PageTitle lead={texts.lead} up={{ href: ACCOUNTS, label: texts.all }}>
              {texts.title}
            </PageTitle>
            <WhenLoaded from={loaded} what={texts.what}>
              {(answer) =>
                loaded.state === 'there' ? <Inviting all={answer} again={loaded.again} /> : null
              }
            </WhenLoaded>
          </>
        }
      />
    </OwnFrame>
  );
}

/** One that was just made. Its link is only here, and gone with the page. */
interface Made extends InvitationAnswer {
  readonly email: string;
  readonly endsEarlier: boolean;
}

/** What came of a press in the list. */
type Came = { readonly done: string } | { readonly gone: string };

const isSame = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

function Inviting(props: { readonly all: InvitationsAnswer; readonly again: Again }): ReactElement {
  const { all, again } = props;
  const { invitations, takesPasswords } = all;
  const server = useServer();
  const { renewed } = useOwnSession();
  const inviting = useSaving();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<{ readonly text: string }>();
  const [made, setMade] = useState<Made>();
  const form = useFocusOnWrong(error);

  const invite = (address: string) => {
    const email = address.trim();
    setError(email === '' ? { text: texts.noEmail } : undefined);
    if (email === '') return;
    inviting.save(async () => {
      const sent = await server.send(ROUTES.invite, { body: { email } });
      if (sent.ok) {
        const endsEarlier = invitations.some((each) => each.isOpen && isSame(each.email, email));
        setMade({ ...sent.answer, email, endsEarlier });
        setTyped('');
        return again();
      }
      setMade(undefined);
      // In the field, also when it was a button in the list, because what is wrong stands there.
      setTyped(address);
      const { reason, statusCode, problems = [] } = sent.error ?? {};
      if (statusCode === 403) await renewed();
      const wrong =
        reason === 'address-has-account'
          ? texts.hasAccount
          : problems.find(({ field }) => field === 'email')?.message;
      if (wrong !== undefined) {
        setError({ text: wrong });
        return undefined;
      }
      // It may have worked all the same, when only the answer got lost.
      await again();
      return sent.failure;
    });
  };

  return (
    <>
      {takesPasswords ? (
        <form
          ref={form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            invite(typed);
          }}
        >
          <TextField
            label={texts.email}
            hint={texts.emailHint}
            type="email"
            value={typed}
            error={error?.text}
            onChange={(email) => {
              setTyped(email);
              inviting.forget();
            }}
          />
          <Buttons>
            <Button type="submit" look="main">
              {inviting.saving ? texts.making : texts.make}
            </Button>
          </Buttons>
        </form>
      ) : (
        <Note kind="stopped" isQuiet title={texts.off}>
          {texts.offText}
        </Note>
      )}
      {inviting.failure === undefined ? null : (
        <Problem failure={inviting.failure}>{texts.lost}</Problem>
      )}
      {made === undefined ? null : <TheLink key={made.id} made={made} />}
      <List
        {...{ all, again }}
        busy={inviting.saving}
        onInvite={invite}
        onGone={(id) => {
          setMade((before) => (before?.id === id ? undefined : before));
        }}
      />
    </>
  );
}

/** It comes after a press, so the focus goes to it. */
function TheLink({ made }: { readonly made: Made }): ReactElement {
  const now = useNow();
  const id = useId();
  const place = useRef<HTMLElement>(null);
  useEffect(() => {
    place.current?.focus();
  }, []);
  return (
    <section ref={place} tabIndex={-1} aria-labelledby={id} className="ui-card ui-card-outlined">
      <h2 id={id}>{texts.linkFor(made.email)}</h2>
      <ToCopy pieces={[{ name: texts.link, text: made.link }]} />
      <Note kind="warning" isQuiet title={texts.now}>
        {texts.nowText}
      </Note>
      <PlainList
        points={[
          texts.passOn,
          texts.worksUntil(made.endsAt, now),
          texts.whoeverHasIt,
          texts.noAdmin,
          ...(made.endsEarlier ? [texts.earlierEnds] : []),
        ]}
      />
    </section>
  );
}

function List(props: {
  readonly all: InvitationsAnswer;
  readonly again: Again;
  readonly busy: boolean;
  readonly onInvite: (email: string) => void;
  readonly onGone: (id: string) => void;
}): ReactElement {
  const { all, again, busy, onInvite, onGone } = props;
  const now = useNow();
  const server = useServer();
  const { renewed } = useOwnSession();
  const { saving, failure, save, forget } = useSaving();
  const [asking, setAsking] = useState<ListedInvitationAnswer>();
  const [came, setCame] = useState<Came>();
  const news = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone with its row, so the keys go on where the page says what came of it.
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (pressed > 0) news.current?.focus();
  }, [pressed]);

  const withdraw = (id: string, its?: ListedInvitationAnswer) => {
    setCame(undefined);
    save(async () => {
      const sent = await server.send(ROUTES.withdrawInvitation, { params: { invitation: id } });
      const { statusCode } = sent.ok ? {} : (sent.error ?? {});
      if (statusCode === 403) await renewed();
      const isGone = statusCode === 404;
      if (sent.ok || isGone) onGone(id);
      // Also after a no: it may have worked all the same, when only the answer got lost.
      const failed = await again();
      setAsking(undefined);
      setPressed((before) => before + 1);
      if (!sent.ok && !isGone) return sent.failure;
      const isOpen = its?.isOpen === true;
      if (isOpen) setCame(isGone ? { gone: its.email } : { done: texts.isWithdrawn(its.email) });
      else setCame({ done: texts.isOff });
      return failed;
    });
  };
  const takeOff = (which: string, id: string) => {
    const [take, off] = texts.takeOff;
    return (
      <Button
        size="small"
        onClick={() => {
          withdraw(id);
        }}
      >
        {take} <span className="ui-unseen">{which}</span> {off}
      </Button>
    );
  };

  const isEmpty = all.invitations.length + all.damaged.length === 0;
  return (
    <Section title={texts.list}>
      {isEmpty ? <Empty>{texts.none}</Empty> : <p>{texts.listText}</p>}
      <div ref={news} tabIndex={-1}>
        <Outcome>{came !== undefined && 'done' in came ? came.done : undefined}</Outcome>
        {came !== undefined && 'gone' in came ? (
          <Note kind="warning" title={texts.wasGone(came.gone)}>
            {texts.wasGoneText}
          </Note>
        ) : null}
        {failure === undefined ? null : <Problem failure={failure} />}
      </div>
      {isEmpty ? null : (
        <Rows name={texts.list}>
          {all.invitations.map((its) => {
            const { id, email, endsAt, isOpen } = its;
            const isOver = new Date(endsAt) <= now;
            return isOpen && !isOver ? (
              <Row
                key={id}
                icon="letter"
                title={email}
                text={texts.until(endsAt, now)}
                end={texts.left(endsAt, now)}
                action={
                  <Button
                    size="small"
                    onClick={() => {
                      forget();
                      setCame(undefined);
                      setAsking(its);
                    }}
                  >
                    {texts.withdraw} <span className="ui-unseen">{texts.withdrawWhich(email)}</span>
                  </Button>
                }
              />
            ) : (
              <Row
                key={id}
                quiet
                icon="letter"
                title={email}
                text={isOver ? texts.ranOut(endsAt, now) : texts.doesNotWork}
                action={
                  <Buttons>
                    {all.takesPasswords ? (
                      <Button
                        size="small"
                        disabled={busy}
                        onClick={() => {
                          setCame(undefined);
                          onInvite(email);
                        }}
                      >
                        {texts.again} <span className="ui-unseen">{texts.againFor(email)}</span>
                      </Button>
                    ) : null}
                    {takeOff(email, id)}
                  </Buttons>
                }
              />
            );
          })}
          {all.damaged.map(({ id }, at) => (
            <Row
              key={id ?? at}
              icon="warning"
              title={texts.unreadable}
              text={texts.unreadableText}
              action={id === undefined ? undefined : takeOff(texts.unreadableOne, id)}
            />
          ))}
        </Rows>
      )}
      {asking === undefined ? null : (
        <Question
          title={texts.question(asking.email)}
          yes={texts.withdraw}
          no={texts.cancel}
          busy={saving}
          onYes={() => {
            withdraw(asking.id, asking);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          <PlainList points={texts.points} />
        </Question>
      )}
    </Section>
  );
}
