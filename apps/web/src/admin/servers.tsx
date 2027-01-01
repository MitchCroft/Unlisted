import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  ROUTES,
  USUAL_MAIL_PORTS,
  checkAllowable,
  type AllowedServerAnswer,
  type AllowedServersAnswer,
  type FieldProblem,
} from '@unlisted/core';
import { useFocusOnWrong } from '../auth/focus-wrong.js';
import { useAccount } from '../navigation/account.js';
import { SERVERS } from '../navigation/places.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useAnswer, useSaving, useServer, type Again } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import {
  Button,
  Buttons,
  Columns,
  Empty,
  FieldPair,
  Note,
  Outcome,
  PageTitle,
  Problem,
  Question,
  Row,
  Rows,
  Section,
  SelectField,
  TextField,
} from '../ui/index.js';
import { texts } from './servers-texts.js';

/** What an admin allows for the whole app. So far these are the mail servers in the admin's own network. */
export function Servers(): ReactElement {
  const isAdmin = useAccount().who.role === 'admin';
  // The server refuses everybody else as well.
  const loaded = useAnswer(ROUTES.allowedMailServers, isAdmin ? {} : undefined);
  if (!isAdmin) return <UnknownPage />;
  return (
    <OwnFrame current={SERVERS}>
      <Columns
        list={
          <WhenLoaded from={loaded} what={texts.what}>
            {(answer) => (
              <>
                <PageTitle>{texts.title}</PageTitle>
                {loaded.state === 'there' ? (
                  <MailServers answer={answer} again={loaded.again} />
                ) : null}
              </>
            )}
          </WhenLoaded>
        }
      />
    </OwnFrame>
  );
}

/** A server that somebody wants to take back. Without `its`, it is one that cannot be read. */
interface Asking {
  readonly number: number;
  readonly its: AllowedServerAnswer | undefined;
  /** As the question says it. */
  readonly mailboxes: number;
  /** The server counted another number than the one that was in the question before. */
  readonly changed?: boolean;
}

function MailServers(props: {
  readonly answer: AllowedServersAnswer;
  readonly again: Again;
}): ReactElement {
  const { servers, unreadable } = props.answer;
  const { again } = props;
  const server = useServer();
  const { saving, failure, save, forget } = useSaving();
  const [asking, setAsking] = useState<Asking>();
  const [said, setSaid] = useState<string>();
  const news = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone with its row, so the keys go on where the page says what came of it.
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (pressed > 0) news.current?.focus();
  }, [pressed]);

  const ask = (next: Asking) => {
    forget();
    setSaid(undefined);
    setAsking(next);
  };
  const takeBack = ({ number, its, mailboxes }: Asking) => {
    save(async () => {
      const sent = await server.send(ROUTES.takeBackMailServer, {
        params: { server: String(number) },
        body: { mailboxes },
      });
      if (!sent.ok && sent.error?.reason === 'confirm-take-back') {
        setAsking({ number, its, mailboxes: sent.error.details.mailboxes, changed: true });
        return again();
      }
      setAsking(undefined);
      setPressed((before) => before + 1);
      const isGone = !sent.ok && sent.error?.statusCode === 404;
      if (!sent.ok && !isGone) return sent.failure;
      setSaid(
        isGone
          ? texts.wasGone
          : its === undefined
            ? texts.unreadableIsGone
            : texts.isTakenBack(its.host),
      );
      return again();
    });
  };

  return (
    <>
      <Section title={texts.allowed}>
        <p>{texts.allowedText}</p>
        {servers.length + unreadable.length === 0 ? (
          <Empty>{texts.none}</Empty>
        ) : (
          <Rows name={texts.allowed}>
            {servers.map((its) => (
              <Row
                key={its.number}
                title={its.host}
                text={`${texts.portAndUse(its)}. ${texts.mailboxes(its.mailboxes)}.`}
                action={
                  <TakeBack
                    which={texts.takeBackWhich(its)}
                    onPress={() => {
                      ask({ number: its.number, its, mailboxes: its.mailboxes });
                    }}
                  />
                }
              />
            ))}
            {unreadable.map((number) => (
              <Row
                key={number}
                icon="warning"
                title={texts.unreadable}
                text={texts.unreadableText}
                action={
                  <TakeBack
                    which={texts.takeBackUnreadable}
                    onPress={() => {
                      ask({ number, its: undefined, mailboxes: 0 });
                    }}
                  />
                }
              />
            ))}
          </Rows>
        )}
        <div ref={news} tabIndex={-1}>
          <Outcome>{said}</Outcome>
          {failure === undefined ? null : <Problem failure={failure} />}
        </div>
      </Section>
      <AllowOne
        again={again}
        onPress={() => {
          setSaid(undefined);
        }}
      />
      {asking === undefined ? null : (
        <Question
          title={
            asking.its === undefined ? texts.questionUnreadable : texts.question(asking.its.host)
          }
          yes={texts.takeBack}
          no={texts.keep}
          busy={saving}
          onYes={() => {
            takeBack(asking);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          {asking.changed === true ? (
            <Note kind="warning" title={texts.changed}>
              {texts.changedText}
            </Note>
          ) : null}
          {asking.its === undefined ? (
            <p>{texts.nothingStops}</p>
          ) : (
            <>
              <p>{texts.portAndUse(asking.its)}</p>
              <p>{texts.then(asking.mailboxes)}</p>
              {asking.mailboxes > 0 &&
              USUAL_MAIL_PORTS[asking.its.use].includes(asking.its.port) ? (
                <p>{texts.onTheInternet}</p>
              ) : null}
              {asking.mailboxes === 0 ? null : <p>{texts.workNow}</p>}
            </>
          )}
        </Question>
      )}
    </>
  );
}

const TakeBack = (props: {
  readonly which: string;
  readonly onPress: () => void;
}): ReactElement => (
  <Button size="small" onClick={props.onPress}>
    {texts.takeBack} <span className="ui-unseen">{props.which}</span>
  </Button>
);

const FIELDS = ['host', 'port', 'use'] as const;
type Errors = Partial<Record<(typeof FIELDS)[number], string>>;
/** The first one for each field. */
const errorsFrom = (problems: readonly FieldProblem[]): Errors =>
  Object.fromEntries(
    FIELDS.flatMap((field) => {
      const found = problems.find((problem) => problem.field === field);
      return found === undefined ? [] : [[field, found.message]];
    }),
  );
const USES = ['sending', 'reading'] as const;
const EMPTY = { host: '', port: '', use: '' };

function AllowOne(props: { readonly again: Again; readonly onPress: () => void }): ReactElement {
  const server = useServer();
  const { failure, save, forget } = useSaving();
  const [typed, setTyped] = useState(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [said, setSaid] = useState<string>();
  const form = useFocusOnWrong(errors);

  const change = (more: Partial<typeof EMPTY>) => {
    setTyped((before) => ({ ...before, ...more }));
    setSaid(undefined);
    forget();
  };
  const allow = () => {
    props.onPress();
    setSaid(undefined);
    save(async () => {
      const use = USES.find((each) => each === typed.use);
      // Anything but digits is no port, and 0 is none either.
      const port = /^\d{1,6}$/.test(typed.port.trim()) ? Number(typed.port) : 0;
      const checked = checkAllowable({ host: typed.host, port, use: use ?? 'sending' });
      if (!checked.ok || use === undefined) {
        setErrors({
          ...(checked.ok ? {} : errorsFrom(checked.problems)),
          ...(use === undefined ? { use: texts.chooseUse } : {}),
        });
        return undefined;
      }
      const sent = await server.send(ROUTES.allowMailServer, { body: checked.server });
      const problems = sent.ok ? [] : (sent.error?.problems ?? []);
      const wrong = errorsFrom(problems);
      setErrors(wrong);
      if (!sent.ok) return Object.keys(wrong).length > 0 ? undefined : sent.failure;
      // The name stays, because the same server often has another port for the other use.
      setTyped({ ...EMPTY, host: checked.server.host });
      setSaid(texts.isAllowed(checked.server));
      return props.again();
    });
  };

  return (
    <Section title={texts.another}>
      <p>{texts.anotherText}</p>
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          allow();
        }}
      >
        <FieldPair>
          <TextField
            label={texts.name}
            hint={texts.nameHint}
            placeholder={texts.hostExample}
            exact
            value={typed.host}
            error={errors.host}
            onChange={(host) => {
              change({ host });
            }}
          />
          <TextField
            label={texts.port}
            hint={texts.portHint}
            exact
            value={typed.port}
            error={errors.port}
            onChange={(port) => {
              change({ port });
            }}
          />
        </FieldPair>
        <SelectField
          label={texts.use}
          hint={texts.useHint}
          value={typed.use}
          error={errors.use}
          options={[
            { value: '', label: texts.choose },
            ...USES.map((value) => ({ value, label: texts.useOptions[value] })),
          ]}
          onChange={(use) => {
            change({ use });
          }}
        />
        <Buttons>
          <Button type="submit" look="main">
            {texts.allow}
          </Button>
        </Buttons>
      </form>
      <Outcome>{said}</Outcome>
      {failure === undefined ? null : <Problem failure={failure} />}
    </Section>
  );
}
