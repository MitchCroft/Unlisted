import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { ROUTES, type AccountAnswer, type AccountsAnswer } from '@unlisted/core';
import { useOwnSession, useSignedOut } from '../auth/use-who.js';
import { useAccount } from '../navigation/account.js';
import { ACCOUNTS, INVITATIONS } from '../navigation/places.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useAnswer, useSaving, useServer, type Again, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import {
  AppLink,
  Button,
  Buttons,
  Columns,
  Facts,
  Note,
  Outcome,
  PageTitle,
  PlainList,
  Problem,
  Question,
  Row,
  Rows,
  Section,
} from '../ui/index.js';
import { texts } from './accounts-texts.js';
import { NewPassword } from './new-password.js';

const useIsAdmin = (): boolean => useAccount().who.role === 'admin';
/** The server refuses everybody else as well. */
const useAccounts = (): Loaded<AccountsAnswer> =>
  useAnswer(ROUTES.accounts, useIsAdmin() ? {} : undefined);

/** All accounts, the own one first. Nothing here is about the people in them, not even how many they are. */
export function Accounts(): ReactElement {
  const { who } = useAccount();
  const loaded = useAccounts();
  if (who.role !== 'admin') return <UnknownPage />;
  return (
    <OwnFrame current={ACCOUNTS}>
      <Columns
        list={
          <WhenLoaded from={loaded} what={texts.what}>
            {({ accounts, takesPasswords }) => (
              <>
                <PageTitle lead={texts.lead}>{texts.title}</PageTitle>
                {takesPasswords ? (
                  <Buttons>
                    <AppLink
                      href={INVITATIONS}
                      className="ui-button ui-button-plain ui-button-normal"
                    >
                      {texts.invite}
                    </AppLink>
                  </Buttons>
                ) : null}
                <Rows name={texts.title}>
                  {inOrder(accounts, who.id).map((its) => (
                    <Row
                      key={its.id}
                      href={`${ACCOUNTS}/${its.id}`}
                      icon="person"
                      title={its.displayName}
                      text={its.email}
                      quiet={its.status === 'disabled'}
                      {...endOf(its, who.id)}
                    />
                  ))}
                </Rows>
              </>
            )}
          </WhenLoaded>
        }
      />
    </OwnFrame>
  );
}

const inOrder = (accounts: readonly AccountAnswer[], own: string): readonly AccountAnswer[] =>
  accounts.toSorted(
    (one, other) =>
      Number(other.id === own) - Number(one.id === own) ||
      one.displayName.localeCompare(other.displayName) ||
      one.email.localeCompare(other.email),
  );

function endOf(its: AccountAnswer, own: string): { readonly end?: string } {
  const { ends } = texts;
  const words = [
    ...(its.role === 'admin' ? [ends.admin] : []),
    ...(its.id === own ? [ends.you] : []),
    ...(its.status === 'disabled' ? [ends.off] : its.canSignIn ? [] : [ends.cannot]),
    ...(its.passwordLink === undefined ? [] : [ends.link]),
  ].join(', ');
  return words === '' ? {} : { end: words.replace(/^./, (first) => first.toUpperCase()) };
}

/** One of them, and what an admin can change about it. */
export function OneAccount({ accountId }: { readonly accountId: string }): ReactElement {
  const loaded = useAccounts();
  const isAdmin = useIsAdmin();
  // They were an admin when they pressed the button. It stays said after the app knows that they are none.
  const [isOver, setIsOver] = useState(false);
  if (!isAdmin) return isOver ? <NoAdminAnyMore /> : <UnknownPage />;
  return (
    <OwnFrame current={ACCOUNTS}>
      <Columns
        list={
          <WhenLoaded from={loaded} what={texts.what}>
            {(answer) => {
              const its = answer.accounts.find(({ id }) => id === accountId);
              return its === undefined || loaded.state !== 'there' ? (
                <PageTitle lead={texts.noSuchText} up={UP}>
                  {texts.noSuch}
                </PageTitle>
              ) : (
                <Account its={its} all={answer} again={loaded.again} onOver={setIsOver} />
              );
            }}
          </WhenLoaded>
        }
      />
    </OwnFrame>
  );
}

const UP = { href: ACCOUNTS, label: texts.all };

/** After a press, so the focus goes to it. */
function NoAdminAnyMore(): ReactElement {
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus();
  }, []);
  return (
    <OwnFrame current="">
      <Columns
        list={
          <PageTitle lead={texts.noAdminText} up={{ href: '/', label: texts.toStart }}>
            {texts.noAdmin}
          </PageTitle>
        }
      />
    </OwnFrame>
  );
}

type Change = 'off' | 'on' | 'make' | 'take';
/** What the server said no to, because something has changed since the page was loaded. */
const NOTES = {
  'last-admin': [texts.nowLast, texts.nowLastText],
  'service-decides': [texts.nowService, texts.nowServiceText],
} as const;
type Came = { readonly done: string } | { readonly no: keyof typeof NOTES };

function Account(props: {
  readonly its: AccountAnswer;
  readonly all: AccountsAnswer;
  readonly again: Again;
  /** Whoever is signed in is no admin any more. */
  readonly onOver: (isOver: boolean) => void;
}): ReactElement {
  const { its, all, again, onOver } = props;
  const isYou = its.id === useAccount().who.id;
  const server = useServer();
  const { renewed } = useOwnSession();
  const signedOut = useSignedOut();
  const { saving, failure, save, forget } = useSaving();
  const [asking, setAsking] = useState<Change>();
  const [came, setCame] = useState<Came>();
  const news = useRef<HTMLDivElement>(null);
  // The button that was pressed is another one now, so the keys go on where the page says what came of it.
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (pressed > 0) news.current?.focus();
  }, [pressed]);

  const ask = (change: Change) => {
    forget();
    setCame(undefined);
    setAsking(change);
  };
  const send = (change: Change) => {
    const params = { account: its.id };
    if (change === 'off') return server.send(ROUTES.disableAccount, { params });
    if (change === 'on') return server.send(ROUTES.enableAccount, { params });
    return server.send(ROUTES.setRole, {
      params,
      body: { role: change === 'make' ? 'admin' : 'user' },
    });
  };
  const change = (what: Change) => {
    save(async () => {
      const sent = await send(what);
      if (sent.ok && isYou && what === 'off') {
        signedOut();
        return undefined;
      }
      // Either they gave it up, or somebody took it from them a moment ago.
      if (sent.ok ? isYou && what === 'take' : sent.error?.statusCode === 403) {
        onOver(true);
        await renewed();
      }
      // Also after a no: it may have worked all the same, when only the answer got lost. The page says what
      // came of it once it shows that too.
      const failed = await again();
      setAsking(undefined);
      setPressed((before) => before + 1);
      const reason = sent.ok ? undefined : sent.error?.reason;
      if (sent.ok) setCame({ done: DONE[what](its.displayName) });
      else if (reason === 'last-admin' || reason === 'service-decides') setCame({ no: reason });
      else return sent.failure;
      return failed;
    });
  };

  const service = texts.theService(all.service?.name);
  const byGroup = groupOf(all);
  const { displayName: name, signsInWith } = its;
  return (
    <>
      <PageTitle up={UP}>{name}</PageTitle>
      <div ref={news} tabIndex={-1}>
        <Outcome>{came !== undefined && 'done' in came ? came.done : undefined}</Outcome>
        {came !== undefined && 'no' in came ? (
          <Note kind="warning" title={NOTES[came.no][0]}>
            {NOTES[came.no][1]}
          </Note>
        ) : null}
        {failure === undefined ? null : <Problem failure={failure} />}
      </div>
      <Facts
        facts={[
          { name: texts.email, value: its.email },
          { name: texts.kind, value: texts.kinds[its.role] },
          { name: texts.signsInWith, value: texts.ways(signsInWith, service) },
          {
            name: texts.state,
            value:
              its.status === 'disabled'
                ? texts.states.off
                : its.canSignIn
                  ? texts.states.can
                  : texts.states.cannot(signsInWith),
          },
        ]}
      />
      {all.takesPasswords ? (
        <NewPassword
          {...{ its, isYou, again }}
          onForbidden={() => {
            onOver(true);
            return renewed();
          }}
        />
      ) : null}
      <AdminRight
        {...{ its, isYou, service, saving, byGroup, onAsk: ask }}
        group={all.service?.adminGroup ?? ''}
      />
      <OnOrOff {...{ its, isYou, saving, byGroup, onAsk: ask }} />
      {asking === undefined ? null : (
        <AskFirst
          {...{ its, all, isYou }}
          change={asking}
          busy={saving}
          onYes={() => {
            change(asking);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        />
      )}
    </>
  );
}

const DONE: Readonly<Record<Change, (name: string) => string>> = {
  off: texts.isOff,
  on: texts.isOn,
  make: texts.isAdmin,
  take: texts.isNoAdmin,
};

/** The group that says who is an admin, in words. Undefined when none does. */
const groupOf = ({ service }: AccountsAnswer): string | undefined =>
  service?.adminGroup === undefined
    ? undefined
    : texts.group(service.adminGroup, texts.theService(service.name));

interface PartProps {
  readonly its: AccountAnswer;
  readonly isYou: boolean;
  readonly byGroup: string | undefined;
  readonly saving: boolean;
  readonly onAsk: (change: Change) => void;
}

function AdminRight(
  props: PartProps & { readonly group: string; readonly service: string },
): ReactElement {
  const { its, isYou, saving, byGroup, onAsk, group, service } = props;
  const why = useId();
  const isAdmin = its.role === 'admin';
  const button = (words: string, change: Change) => (
    <Buttons>
      <Button
        disabled={saving}
        offBecause={its.isLastAdmin ? why : undefined}
        onClick={() => {
          onAsk(change);
        }}
      >
        {words}
      </Button>
    </Buttons>
  );
  return (
    <Section title={texts.admin}>
      <p>{texts.adminText}</p>
      {its.serviceDecides ? (
        <p>{texts.serviceDecides(group, service)}</p>
      ) : isAdmin ? (
        button(isYou ? texts.giveUp : texts.take, 'take')
      ) : its.status === 'disabled' ? (
        <p>{texts.onFirst}</p>
      ) : (
        button(texts.make(its.displayName), 'make')
      )}
      {its.isLastAdmin && !its.serviceDecides ? (
        <p id={why} tabIndex={-1} className="ui-below">
          {texts.last(isYou, byGroup)}
        </p>
      ) : null}
    </Section>
  );
}

function OnOrOff({ its, isYou, saving, byGroup, onAsk }: PartProps): ReactElement {
  const why = useId();
  const isOff = its.status === 'disabled';
  const { displayName: name } = its;
  return (
    <Section title={isOff ? texts.on : texts.off}>
      <p>{isOff ? texts.onText(name) : texts.offText(name, isYou)}</p>
      <Buttons>
        <Button
          disabled={saving}
          offBecause={its.isLastAdmin ? why : undefined}
          onClick={() => {
            onAsk(isOff ? 'on' : 'off');
          }}
        >
          {isOff ? texts.onButton : texts.offButton}
        </Button>
      </Buttons>
      {its.isLastAdmin ? (
        <p id={why} tabIndex={-1} className="ui-below">
          {texts.lastStaysOn(isYou, byGroup)}
        </p>
      ) : null}
    </Section>
  );
}

/** What happens then, in plain words, before anything does. */
function AskFirst(props: {
  readonly its: AccountAnswer;
  readonly all: AccountsAnswer;
  readonly isYou: boolean;
  readonly change: Change;
  readonly busy: boolean;
  readonly onYes: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { its, all, isYou, change, busy, onYes, onClose } = props;
  const { title, yes, points, alone } = questionOf(change, its, all, isYou);
  return (
    <Question title={title} yes={yes} no={texts.cancel} {...{ busy, onYes, onClose }}>
      <PlainList points={points} />
      {alone === undefined ? null : (
        <Note kind="warning" title={alone[0]} isQuiet>
          {alone[1]}
        </Note>
      )}
    </Question>
  );
}

function questionOf(
  change: Change,
  its: AccountAnswer,
  all: AccountsAnswer,
  isYou: boolean,
): {
  readonly title: string;
  readonly yes: string;
  readonly points: readonly string[];
  /** What somebody who does it to themselves cannot undo alone. */
  readonly alone?: readonly [string, string];
} {
  const { takesPasswords, service } = all;
  const { displayName: name, role, serviceDecides, signsInWith: ways } = its;
  const isAdmin = role === 'admin';
  switch (change) {
    case 'off':
      return {
        title: texts.offQuestion(name, isYou),
        yes: texts.yesOff,
        points: texts.offPoints(name, { isYou, isAdmin }),
        ...(isYou ? { alone: [texts.offYou, texts.offYouText] } : {}),
      };
    case 'on': {
      const canSignInThen =
        (takesPasswords && ways.includes('password')) || ways.includes('service');
      const isByService = isAdmin && serviceDecides;
      return {
        title: texts.onQuestion(name),
        yes: texts.yesOn,
        points: [
          ...texts.onPoints(name, { isAdmin: isAdmin && !isByService, ways, canSignInThen }),
          ...(isByService
            ? [
                texts.onAdminOfService(
                  name,
                  service?.adminGroup ?? '',
                  texts.theService(service?.name),
                ),
              ]
            : []),
        ],
      };
    }
    case 'make':
      return {
        title: texts.makeQuestion(name),
        yes: texts.yesMake,
        points: texts.makePoints(name, groupOf(all)),
      };
    case 'take':
      return isYou
        ? {
            title: texts.giveUpQuestion,
            yes: texts.yesGiveUp,
            points: texts.giveUpPoints,
            alone: [texts.giveUpYou, texts.giveUpYouText],
          }
        : { title: texts.takeQuestion(name), yes: texts.yesTake, points: texts.takePoints(name) };
  }
}
