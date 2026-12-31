import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ROUTES, type OnHoldAnswer, type OnHoldListAnswer } from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { ON_HOLD } from '../navigation/places.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useAnswer, useSaving, useServer, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { clock, moment, pastDay } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  Button,
  Buttons,
  Columns,
  Empty,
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
  Topic,
  WithCode,
} from '../ui/index.js';
import { texts } from './texts.js';

const isAdmin = ({ who }: ReturnType<typeof useAccount>): boolean => who.role === 'admin';
/** The server refuses everybody else as well. */
const useOnHold = (): Loaded<OnHoldListAnswer> =>
  useAnswer(ROUTES.peopleOnHold, isAdmin(useAccount()) ? {} : undefined);

const nameOf = ({ name }: OnHoldAnswer): string => name ?? texts.noName;

/** Everybody whose work has stopped until an admin says how it goes on. */
export function PeopleOnHold(): ReactElement {
  const now = useNow();
  const loaded = useOnHold();
  if (!isAdmin(useAccount())) return <UnknownPage />;
  return (
    <OwnFrame current={ON_HOLD}>
      <Columns
        list={
          <WhenLoaded from={loaded} what={texts.what}>
            {({ people }) =>
              people.length === 0 ? (
                <>
                  <PageTitle>{texts.title}</PageTitle>
                  <Empty title={texts.nobody}>{texts.nobodyText}</Empty>
                </>
              ) : (
                <>
                  <PageTitle lead={texts.lead}>{texts.title}</PageTitle>
                  <Rows name={texts.title}>
                    {people.map((held) => (
                      <Row
                        key={held.id}
                        href={`${ON_HOLD}/${held.id}`}
                        icon="stopped"
                        title={nameOf(held)}
                        text={texts.cases[held.why].title}
                        told
                        end={
                          held.since === undefined
                            ? texts.notNoticed
                            : texts.since(moment(held.since, now))
                        }
                      />
                    ))}
                  </Rows>
                </>
              )
            }
          </WhenLoaded>
        }
      />
    </OwnFrame>
  );
}

/** One of them: what has happened, what to look for first, and the way on without another copy. */
export function PersonOnHold({ personId }: { readonly personId: string }): ReactElement {
  const loaded = useOnHold();
  // Who it was, once the person is not in the list any more.
  const [shown, setShown] = useState<string>();
  if (!isAdmin(useAccount())) return <UnknownPage />;
  return (
    <OwnFrame current={ON_HOLD}>
      <Columns
        list={
          <WhenLoaded from={loaded} what={texts.what}>
            {({ people }) => {
              const held = people.find(({ id }) => id === personId);
              if (held !== undefined && loaded.state === 'there') {
                return <Held held={held} again={loaded.again} onShown={setShown} />;
              }
              return shown === undefined ? (
                <PageTitle lead={texts.notHeldText} up={UP}>
                  {texts.notHeld}
                </PageTitle>
              ) : (
                <GoesOn name={shown} />
              );
            }}
          </WhenLoaded>
        }
      />
    </OwnFrame>
  );
}

/** After a press, so the focus goes to it. */
function GoesOn({ name }: { readonly name: string }): ReactElement {
  useEffect(() => {
    // Without a part of its own around it, because the list gives its title a size of its own.
    document.querySelector<HTMLElement>('main h1')?.focus();
  }, []);
  return (
    <PageTitle lead={texts.goesOnText} up={UP}>
      {texts.goesOn(name)}
    </PageTitle>
  );
}

const UP = { href: ON_HOLD, label: texts.everybody };
type Said = 'looked' | 'changed' | 'notOver' | 'unreadable';
const REASONS: Readonly<Record<string, Said>> = {
  'changed-since': 'changed',
  'work-not-over': 'notOver',
  'folder-unreadable': 'unreadable',
};
const NOTES = {
  changed: [texts.changed, texts.changedText],
  notOver: [texts.notOver, texts.notOverText],
  unreadable: [texts.unreadable, texts.unreadableText],
} as const;

function Held(props: {
  readonly held: OnHoldAnswer;
  readonly again: Extract<Loaded<OnHoldListAnswer>, { state: 'there' }>['again'];
  readonly onShown: (name: string) => void;
}): ReactElement {
  const { held, again, onShown } = props;
  const now = useNow();
  const server = useServer();
  const { saving, failure, save } = useSaving();
  const [said, setSaid] = useState<Said>();
  const [asking, setAsking] = useState<{ readonly about: OnHoldAnswer; readonly twice: boolean }>();
  const { fingerprint, folder, id, lastEntryOn, since, why } = held;
  const { title, text, check, newest, then } = texts.cases[why];
  const name = nameOf(held);
  const [news, reason, looked] = [
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
  ];
  /** What the page showed when somebody pressed a button. */
  const pressed = useRef<OnHoldAnswer>(undefined);
  // The button is off while it works, and loses the focus. The keys go on where something is new.
  useEffect(() => {
    const before = pressed.current;
    if (saving || before === undefined) return;
    pressed.current = undefined;
    const isSame = JSON.stringify(before) === JSON.stringify(held);
    (said !== 'looked' ? news : isSame ? looked : reason).current?.focus();
  }, [saving, said, held]);

  const look = () => {
    pressed.current = held;
    setSaid(undefined);
    onShown(name);
    save(async () => {
      const failed = await again();
      if (failed === undefined) setSaid('looked');
      return failed;
    });
  };
  /** With what the question was about, and not with what the page may have loaded since. */
  const use = (about: OnHoldAnswer) => {
    pressed.current = held;
    setSaid(undefined);
    onShown(name);
    save(async () => {
      const sent = await server.send(ROUTES.useWhatIsThere, {
        params: { held: id },
        body:
          about.fingerprint === undefined
            ? { fromNothing: true }
            : { fingerprint: about.fingerprint },
      });
      setAsking(undefined);
      const reason = sent.ok ? undefined : REASONS[sent.error?.reason ?? ''];
      if (!sent.ok && reason === undefined) return sent.failure;
      const failed = await again();
      setSaid(reason);
      return failed;
    });
  };
  const note = said === undefined || said === 'looked' ? undefined : NOTES[said];
  return (
    <>
      <PageTitle up={UP}>{name}</PageTitle>
      <div ref={news} tabIndex={-1}>
        {note === undefined ? null : (
          <Note kind="warning" title={note[0]}>
            {note[1]}
          </Note>
        )}
        {failure === undefined ? null : <Problem failure={failure} />}
      </div>
      {/* What differs from reason to reason comes first, and what is the same for all of them below it. */}
      <div ref={reason} tabIndex={-1}>
        <Topic icon="stopped" title={title}>
          <p>
            <b>{texts.checkFirst}:</b> {check}
          </p>
          <p className="ui-below">{text}</p>
        </Topic>
      </div>
      <Buttons>
        <Button onClick={look} disabled={saving}>
          {texts.lookAgain}
        </Button>
      </Buttons>
      <div ref={looked} tabIndex={-1}>
        <Outcome>{said === 'looked' ? texts.looked : undefined}</Outcome>
      </div>
      <Facts
        facts={[
          { name: texts.folder, hint: texts.folderHint, value: <code>{folder}</code> },
          ...(why === 'cannot-read' || why === 'jobs-left'
            ? []
            : [{ name: texts.newest, value: thereNow(fingerprint, lastEntryOn, now) }]),
        ]}
      />
      <p className="ui-below">
        {since === undefined
          ? `${texts.notNoticed}.`
          : texts.noticed(`${pastDay(since, now)}, ${clock(since)}`)}
      </p>
      {why === 'jobs-left' ? null : (
        <p className="ui-below">
          <WithCode sentence={why === 'cut-off' ? texts.more : texts.howTo} code="RECORD-02" />
        </p>
      )}
      {then.length === 0 ? null : (
        <Section title={newest === 'goes-on' ? texts.noOther : texts.lastStep}>
          <p>{texts.goOnThen}</p>
          <PlainList points={fingerprint === undefined ? texts.fromNothing : then} />
          <Buttons>
            <Button
              disabled={saving}
              onClick={() => {
                setAsking({ about: held, twice: false });
              }}
            >
              {texts.use}
            </Button>
          </Buttons>
        </Section>
      )}
      {asking === undefined ? null : (
        <UseQuestion
          key={String(asking.twice)}
          name={name}
          fromNothing={asking.about.fingerprint === undefined}
          twice={asking.twice}
          busy={saving}
          onClose={() => {
            setAsking(undefined);
          }}
          onMore={() => {
            setAsking({ ...asking, twice: true });
          }}
          onUse={() => {
            use(asking.about);
          }}
        />
      )}
    </>
  );
}

function thereNow(
  fingerprint: string | undefined,
  lastEntryOn: string | undefined,
  now: Date,
): string {
  if (fingerprint === undefined) return texts.newestNothing;
  if (lastEntryOn === undefined) return texts.newestUnknown;
  // Without a time zone, so that it is the same day everywhere.
  return texts.newestOf(pastDay(`${lastEntryOn}T00:00`, now));
}

/** Where nothing is there, it asks once more, because every company is then written to again. */
function UseQuestion(props: {
  readonly name: string;
  readonly fromNothing: boolean;
  readonly twice: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onMore: () => void;
  readonly onUse: () => void;
}): ReactElement {
  const { name, fromNothing, twice, busy, onClose, onMore, onUse } = props;
  if (twice) {
    return (
      <Question
        title={texts.really}
        yes={texts.startFromNothing}
        onYes={onUse}
        busy={busy}
        onClose={onClose}
      >
        <p>{texts.reallyText(name)}</p>
      </Question>
    );
  }
  return (
    <Question
      title={texts.goOn(name)}
      yes={fromNothing ? texts.yesMore : texts.yes}
      onYes={fromNothing ? onMore : onUse}
      busy={busy}
      onClose={onClose}
    >
      <p>{fromNothing ? texts.goOnNothing : texts.goOnText}</p>
      <p>{texts.noWayBack}</p>
    </Question>
  );
}
