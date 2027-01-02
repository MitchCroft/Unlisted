import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import {
  EVENT_SEVERITY,
  ROUTES,
  type ChannelAnswer,
  type ChannelsAnswer,
  type DeliveryProblemAnswer,
  type EventKind,
  type FieldProblem,
} from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { useFocusOnWrong } from '../auth/focus-wrong.js';
import { useAccount } from '../navigation/account.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { useUnsaved } from '../pages/unsaved.js';
import type { Sent } from '../server/send.js';
import { useAnswer, useSaving, useServer, type Again, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { moment } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  Button,
  Buttons,
  Card,
  Columns,
  Details,
  Empty,
  FieldPair,
  Note,
  Outcome,
  PageTitle,
  PlainList,
  Problem,
  Question,
  Section,
  SmallText,
  Switch,
  TextField,
  ToCopy,
} from '../ui/index.js';
import { texts } from './outside-texts.js';

/** The places outside the app that get the messages of whoever is signed in. */
export function MessagesOutside(): ReactElement {
  const loaded = useAnswer(ROUTES.channels, {});
  return (
    <OwnFrame current={ACCOUNT}>
      <Columns
        list={
          <>
            <PageTitle lead={texts.lead} up={{ href: ACCOUNT, label: texts.account }}>
              {texts.title}
            </PageTitle>
            <Section title={texts.leaves}>
              <WhatLeaves />
            </Section>
            <ChannelsOf from={loaded} />
          </>
        }
      />
    </OwnFrame>
  );
}

export function WhatLeaves(): ReactElement {
  return <PlainList points={texts.leavesPoints} />;
}

/** Each of the places with everything that can be done to it, and the form for another one. */
export function ChannelsOf(props: {
  readonly from: Loaded<ChannelsAnswer>;
  /** The form comes only after a press, for a page that is about more than this. */
  readonly isFolded?: boolean;
}): ReactElement {
  const { from, isFolded = false } = props;
  return (
    <WhenLoaded from={from} what={texts.what}>
      {(answer) =>
        from.state === 'there' ? (
          <Channels answer={answer} again={from.again} isFolded={isFolded} />
        ) : null
      }
    </WhenLoaded>
  );
}

const nameOf = ({ server }: ChannelAnswer): string => server ?? texts.noServer;

function Channels(props: {
  readonly answer: ChannelsAnswer;
  readonly again: Again;
  readonly isFolded: boolean;
}): ReactElement {
  const { answer, again, isFolded } = props;
  const { channels, appServer, damaged } = answer;
  const [said, setSaid] = useState<string>();
  /** Only here, and gone with the page: nobody can ask for it again. */
  const [made, setMade] = useState<
    readonly { readonly id: number; readonly server: string; readonly topic: string }[]
  >([]);
  const madeBefore = useRef(0);
  useUnsaved(made.length > 0);
  const [isAdding, setIsAdding] = useState(false);
  const news = useRef<HTMLDivElement>(null);
  const begin = useRef<HTMLDivElement>(null);
  const wasCancelled = useRef(false);
  useEffect(() => {
    if (isAdding || !wasCancelled.current) return;
    wasCancelled.current = false;
    begin.current?.querySelector('button')?.focus();
  }, [isAdding]);
  // What was pressed is gone with its card, so the keys go on where the page says what came of it.
  const say = (words: string) => {
    setSaid(words);
    news.current?.focus();
  };
  return (
    <>
      <Section title={texts.channels}>
        <div ref={news} tabIndex={-1}>
          <Outcome>{said}</Outcome>
        </div>
        {made.map(({ id, server, topic }) => (
          <MadeTopic
            key={id}
            server={server}
            topic={topic}
            onDone={() => {
              setMade((all) => all.filter((one) => one.id !== id));
              news.current?.focus();
            }}
          />
        ))}
        {damaged === 0 ? null : (
          <Note kind="warning" isQuiet title={texts.damaged(damaged)}>
            {texts.damagedText}
          </Note>
        )}
        {channels.length === 0 ? <Empty>{texts.none}</Empty> : null}
        {channels.map((channel) => (
          <OneChannel
            key={channel.id}
            channel={channel}
            again={again}
            onRemoved={say}
            onPress={() => {
              setSaid(undefined);
            }}
          />
        ))}
      </Section>
      {isFolded && !isAdding ? (
        <div ref={begin}>
          <Buttons>
            <Button
              onClick={() => {
                setSaid(undefined);
                setIsAdding(true);
              }}
            >
              {texts.add}
            </Button>
          </Buttons>
        </div>
      ) : (
        <Section title={texts.add}>
          <AddOne
            appServer={appServer}
            again={again}
            onAdded={(server, topic) => {
              say(texts.added);
              if (topic !== undefined) {
                madeBefore.current += 1;
                const id = madeBefore.current;
                setMade((all) => [...all, { id, server, topic }]);
              }
              setIsAdding(false);
            }}
            onCancel={
              isFolded
                ? () => {
                    wasCancelled.current = true;
                    setIsAdding(false);
                  }
                : undefined
            }
          />
        </Section>
      )}
    </>
  );
}

/** A topic that the app has made up. It comes after a press, so the focus goes to it. */
function MadeTopic(props: {
  readonly server: string;
  readonly topic: string;
  readonly onDone: () => void;
}): ReactElement {
  const id = useId();
  const place = useRef<HTMLElement>(null);
  useEffect(() => {
    place.current?.focus();
  }, []);
  return (
    <section ref={place} tabIndex={-1} aria-labelledby={id} className="ui-card ui-card-outlined">
      <h3 id={id}>{texts.copy}</h3>
      <p>{texts.copyText}</p>
      <ToCopy
        pieces={[
          { name: texts.topic, text: props.topic },
          { name: texts.server, text: props.server },
        ]}
      />
      <SmallText>{texts.copyLost}</SmallText>
      <Buttons>
        <Button onClick={props.onDone}>{texts.copied}</Button>
      </Buttons>
    </section>
  );
}

function OneChannel(props: {
  readonly channel: ChannelAnswer;
  readonly again: Again;
  readonly onRemoved: (words: string) => void;
  readonly onPress: () => void;
}): ReactElement {
  const { channel, again, onRemoved, onPress } = props;
  const { id, failure: notArrived, isEnabled } = channel;
  const server = useServer();
  const now = useNow();
  const { saving, failure, save, forget } = useSaving();
  const [testing, setTesting] = useState(false);
  /** A failure from before is there when the page opens, so nobody is interrupted with it. */
  const [wasTested, setWasTested] = useState(false);
  const [said, setSaid] = useState<string>();
  const [hint, setHint] = useState<string>();
  const [wait, setWait] = useState<number>();
  const [isAsking, setIsAsking] = useState(false);
  const [isChanging, setIsChanging] = useState(false);
  const [isChanged, setIsChanged] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const why = useId();
  /** What was entered is what is being tried, so it stays until that is over. */
  const offBecause = testing ? why : undefined;
  const params = { channelId: id };
  const name = nameOf(channel);

  const begin = () => {
    onPress();
    setSaid(undefined);
    setHint(undefined);
    setWait(undefined);
    setIsChanged(false);
  };
  /** Loads the list again in any case: somebody may have changed it in another tab. */
  const after = async (sent: Sent<unknown>) => {
    const failed = await again();
    return sent.ok || sent.error?.statusCode === 404 ? failed : sent.failure;
  };
  const choose = (body: { isEnabled?: boolean; kinds?: readonly EventKind[] }) => {
    begin();
    save(async () => after(await server.send(ROUTES.chooseForChannel, { params, body })));
  };
  const test = () => {
    save(async () => {
      begin();
      setTesting(true);
      setWasTested(true);
      const sent = await server.send(ROUTES.testChannel, { params });
      const reason = sent.ok ? undefined : sent.error?.reason;
      // Before the page says it, so that it never shows what came of the one before.
      const failed = reason === 'wait' ? undefined : await after(sent);
      setTesting(false);
      if (!sent.ok && sent.error?.reason === 'wait') setWait(sent.error.details.seconds);
      if (sent.ok && sent.answer.problem === undefined) {
        setSaid(texts.arrived);
        setHint(texts.arrivedHint);
      }
      setIsChanged(reason === 'changed-since');
      return reason === 'changed-since' ? undefined : failed;
    });
  };
  const remove = () => {
    save(async () => {
      const sent = await server.send(ROUTES.removeChannel, { params });
      setIsAsking(false);
      const isGone = !sent.ok && sent.error?.statusCode === 404;
      if (!sent.ok && !isGone) return sent.failure;
      onRemoved(isGone ? texts.wasGone : texts.removed(name));
      return again();
    });
  };
  const close = () => {
    place.current?.focus();
    setIsChanging(false);
  };

  return (
    <div ref={place} tabIndex={-1} role="group" aria-label={name}>
      <Card title={isChanging ? texts.changeTitle(name) : name}>
        {isChanging ? (
          <>
            <p>{texts.changeText}</p>
            <TargetForm
              isNew={false}
              server={channel.server ?? ''}
              onCancel={close}
              send={(body) => server.send(ROUTES.changeChannel, { params, body })}
              onSaved={async () => {
                const failed = await again();
                close();
                setSaid(texts.changed);
                return failed;
              }}
            />
          </>
        ) : (
          <>
            {notArrived === undefined || testing ? null : (
              <NotArrived
                problem={notArrived.problem}
                when={moment(notArrived.at, now)}
                isQuiet={!wasTested}
              />
            )}
            <Switch
              label={texts.isOn}
              small={texts.isOnText}
              checked={isEnabled}
              disabled={saving}
              onChange={(next) => {
                choose({ isEnabled: next });
              }}
            />
            <Kinds channel={channel} saving={saving} onChoose={choose} />
            <Outcome>{said}</Outcome>
            <div id={why} tabIndex={-1}>
              <SmallText said>{testing ? texts.testing : hint}</SmallText>
            </div>
            {isChanged ? <Note kind="warning">{texts.changedSince}</Note> : null}
            {wait === undefined ? null : <Note kind="warning">{texts.wait(wait)}</Note>}
            {failure === undefined ? null : <Problem failure={failure} />}
            <Buttons>
              <Button onClick={test}>
                {texts.test} <span className="ui-unseen">{texts.of(name)}</span>
              </Button>
              <Button
                offBecause={offBecause}
                onClick={() => {
                  begin();
                  forget();
                  setIsChanging(true);
                }}
              >
                {texts.change} <span className="ui-unseen">{name}</span>
              </Button>
              <Button
                offBecause={offBecause}
                onClick={() => {
                  begin();
                  forget();
                  setIsAsking(true);
                }}
              >
                {texts.remove} <span className="ui-unseen">{name}</span>
              </Button>
            </Buttons>
          </>
        )}
      </Card>
      {isAsking ? (
        <Question
          title={texts.removeQuestion(name)}
          yes={texts.remove}
          no={texts.keep}
          busy={saving}
          onYes={remove}
          onClose={() => {
            setIsAsking(false);
          }}
        >
          <p>{texts.removeText}</p>
        </Question>
      ) : null}
    </div>
  );
}

function NotArrived(props: {
  readonly problem: DeliveryProblemAnswer;
  readonly when: string;
  readonly isQuiet: boolean;
}): ReactElement {
  const { problem, when, isQuiet } = props;
  // A server that is newer than the page can know more.
  const known = Object.hasOwn(texts.problems, problem) ? problem : 'other';
  return (
    <Note kind="warning" isQuiet={isQuiet} title={texts.failed}>
      {texts.problems[known].map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      <p>{texts.failedAt(when)}</p>
    </Note>
  );
}

/** The kinds that there are, in the order of the page. */
const KINDS = Object.keys(texts.kinds) as readonly (keyof typeof texts.kinds)[];

function Kinds(props: {
  readonly channel: ChannelAnswer;
  readonly saving: boolean;
  readonly onChoose: (choice: { readonly kinds: readonly EventKind[] }) => void;
}): ReactElement {
  const { channel, saving, onChoose } = props;
  const isAdmin = useAccount().who.role === 'admin';
  const chosen = new Set(channel.kinds);
  const shown = KINDS.filter((kind) => kind !== 'work_on_hold' || isAdmin);
  const part = (title: string, kinds: readonly (keyof typeof texts.kinds)[]) => (
    <div role="group" aria-label={title}>
      <p>
        <b>{title}</b>
      </p>
      {kinds.map((kind) => (
        <Switch
          key={kind}
          label={texts.kinds[kind]}
          checked={chosen.has(kind)}
          disabled={saving}
          onChange={(isOn) => {
            // What this page does not show stays as it is.
            const rest = channel.kinds.filter((each) => each !== kind);
            onChoose({ kinds: isOn ? [...rest, kind] : rest });
          }}
        />
      ))}
    </div>
  );
  return (
    <Details summary={texts.which(shown.filter((kind) => chosen.has(kind)).length, shown.length)}>
      {part(
        texts.needsYou,
        shown.filter((kind) => EVENT_SEVERITY[kind] !== 'info'),
      )}
      {part(
        texts.news,
        shown.filter((kind) => EVENT_SEVERITY[kind] === 'info'),
      )}
    </Details>
  );
}

function AddOne(props: {
  readonly appServer: string | undefined;
  readonly again: Again;
  readonly onAdded: (server: string, topic: string | undefined) => void;
  readonly onCancel: (() => void) | undefined;
}): ReactElement {
  const { appServer = '', again, onAdded, onCancel } = props;
  const server = useServer();
  return (
    <>
      <p>{texts.addText}</p>
      <TargetForm
        isNew
        server={appServer}
        onCancel={onCancel}
        send={(body) => server.send(ROUTES.addChannel, { body: { kind: 'ntfy', ...body } })}
        onSaved={async ({ channel, madeTopic }) => {
          // Before the list is loaded again, so that the topic is there also when that does not work.
          onAdded(nameOf(channel), madeTopic);
          return again();
        }}
      />
    </>
  );
}

const FIELDS = ['server', 'topic', 'token', 'username', 'password'] as const;
type Field = (typeof FIELDS)[number];
type Errors = Partial<Record<Field, string>>;
/** The server says it without the name of the field, so that each page can use its own. */
const errorsFrom = (problems: readonly FieldProblem[]): Errors =>
  Object.fromEntries(
    FIELDS.flatMap((field) => {
      const found = problems.find((problem) => problem.field === field);
      return found === undefined ? [] : [[field, `${texts[field]} ${found.message}`]];
    }),
  );

/** Where messages go, for a new channel and for another address of one that is there. */
function TargetForm<Answer>(props: {
  readonly isNew: boolean;
  readonly server: string;
  readonly send: (typed: Partial<Record<Field, string>>) => Promise<Sent<Answer>>;
  readonly onSaved: (answer: Answer) => ReturnType<Again>;
  /** Given when a press has opened the form: the keys go on in it, and another press closes it. */
  readonly onCancel?: (() => void) | undefined;
}): ReactElement {
  const { isNew, onCancel } = props;
  const begin = { server: props.server, topic: '', token: '', username: '', password: '' };
  const [typed, setTyped] = useState<Record<Field, string>>(begin);
  const [errors, setErrors] = useState<Errors>();
  const [most, setMost] = useState<number>();
  const [withPassword, setWithPassword] = useState(false);
  const { failure, save, forget } = useSaving();
  const form = useFocusOnWrong(errors);
  useUnsaved(FIELDS.some((name) => typed[name] !== begin[name]));
  const wasOpened = onCancel !== undefined;
  // The form has just taken the place of a button.
  useEffect(() => {
    if (wasOpened) form.current?.querySelector('input')?.focus();
  }, [form, wasOpened]);

  const field = (name: Field) => ({
    value: typed[name],
    error: errors?.[name],
    exact: true,
    onChange: (value: string) => {
      setTyped((before) => ({ ...before, [name]: value }));
      forget();
    },
  });
  const submit = () => {
    setMost(undefined);
    save(async () => {
      const filled = FIELDS.filter((name) => typed[name].trim() !== '');
      const sent = await props.send(Object.fromEntries(filled.map((name) => [name, typed[name]])));
      if (sent.ok) {
        setErrors(undefined);
        // No secret stays in a field that nobody looks at any more.
        setTyped(begin);
        return props.onSaved(sent.answer);
      }
      if (sent.error?.reason === 'too-many-channels') {
        setMost(sent.error.details.most);
        return undefined;
      }
      const wrong = errorsFrom(sent.error?.problems ?? []);
      setErrors(wrong);
      if (wrong.username !== undefined || wrong.password !== undefined) setWithPassword(true);
      return Object.keys(wrong).length > 0 ? undefined : sent.failure;
    });
  };
  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <TextField
        label={texts.server}
        hint={texts.serverHint}
        type="url"
        placeholder={texts.serverExample}
        {...field('server')}
      />
      <TextField
        label={texts.topic}
        hint={texts.topicHint}
        below={isNew ? texts.topicBelow : texts.topicAgainBelow}
        {...field('topic')}
      />
      <TextField
        label={texts.token}
        hint={texts.tokenHint}
        below={texts.tokenBelow}
        type="password"
        autoComplete="off"
        {...field('token')}
      />
      <Details summary={texts.withPassword} open={withPassword} onToggle={setWithPassword}>
        <FieldPair>
          <TextField label={texts.username} hint={texts.usernameHint} {...field('username')} />
          <TextField
            label={texts.password}
            hint={texts.passwordHint}
            type="password"
            autoComplete="new-password"
            {...field('password')}
          />
        </FieldPair>
      </Details>
      {most === undefined ? null : <Note kind="warning">{texts.most(most)}</Note>}
      {failure === undefined ? null : <Problem failure={failure} />}
      <Buttons>
        <Button type="submit" look="main">
          {isNew ? texts.addIt : texts.saveIt}
        </Button>
        {onCancel === undefined ? null : <Button onClick={onCancel}>{texts.cancel}</Button>}
      </Buttons>
    </form>
  );
}
