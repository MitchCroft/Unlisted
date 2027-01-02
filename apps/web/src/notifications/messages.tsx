import { useEffect, useState, type ReactElement } from 'react';
import {
  ROUTES,
  outsideText,
  type EventKind,
  type MessageAnswer,
  type MessagesAnswer,
} from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { pageOf } from '../navigation/people.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { ON_HOLD } from '../navigation/places.js';
import { useAnswer, useSaving, useServer, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { capital, clock, dayInWords, moment, startOfDay } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  AppLink,
  Button,
  Buttons,
  Columns,
  Earlier,
  Empty,
  ListTools,
  Loading,
  Note,
  Outcome,
  PageTitle,
  Problem,
  Row,
  RowGroup,
  Rows,
  Section,
  Segments,
  ShowAll,
  SmallText,
  useNarrow,
  type Failure,
} from '../ui/index.js';
import { MESSAGES, MESSAGES_OUTSIDE, messagePage } from './address.js';
import { texts } from './messages-texts.js';

type Show = 'all' | 'unread';
/** What this page has changed since the list came: whether a message is read. */
type Marks = Readonly<Record<string, boolean>>;

/** The message centre. A link in a message outside the app opens one of them here, beside the list. */
export function MessagesPage(props: { readonly open?: string }): ReactElement {
  const { open } = props;
  const narrow = useNarrow();
  const [show, setShow] = useState<Show>('all');
  const [marks, setMarks] = useState<Marks>({});
  const loaded = useAnswer(ROUTES.messages, {
    query: show === 'unread' ? { show } : {},
  });
  const mark = (id: string, isRead: boolean) => {
    setMarks((before) => ({ ...before, [id]: isRead }));
  };
  return (
    <OwnFrame current={MESSAGES}>
      <Columns
        list={
          <>
            <PageTitle lead={texts.lead}>{texts.title}</PageTitle>
            <ListTools>
              <Segments
                question={texts.which}
                value={show}
                options={[
                  { value: 'all', label: texts.all },
                  { value: 'unread', label: texts.unread },
                ]}
                onChange={setShow}
              />
            </ListTools>
            <List
              key={show}
              show={show}
              loaded={loaded}
              marks={marks}
              open={open}
              onAllRead={() => {
                setMarks({});
              }}
            />
            <p>
              <AppLink href={MESSAGES_OUTSIDE}>{texts.outside}</AppLink>
            </p>
          </>
        }
        pane={{
          name: texts.chosen,
          back: { href: MESSAGES, label: texts.title },
          open: open !== undefined,
        }}
      >
        {open !== undefined ? (
          <OneMessage key={open} id={open} onMark={mark} />
        ) : narrow ? null : (
          <PageTitle lead={texts.chooseOneText}>{texts.chooseOne}</PageTitle>
        )}
      </Columns>
    </OwnFrame>
  );
}

function List(props: {
  readonly show: Show;
  readonly loaded: Loaded<MessagesAnswer>;
  readonly marks: Marks;
  readonly open: string | undefined;
  readonly onAllRead: () => void;
}): ReactElement {
  const { show, loaded, marks, open, onAllRead } = props;
  const server = useServer();
  const now = useNow();
  const { lookForMessages } = useAccount();
  const [older, setOlder] = useState<readonly MessagesAnswer[]>([]);
  const fetching = useSaving();
  const marking = useSaving();

  const startAgain = async (): Promise<Failure | undefined> => {
    if (loaded.state !== 'there') return undefined;
    const failed = await loaded.again();
    if (failed === undefined) setOlder([]);
    return failed;
  };
  const markAll = (newest: NonNullable<MessagesAnswer['newest']>) => {
    marking.save(async () => {
      const sent = await server.send(ROUTES.markAllMessages, { body: { as: 'read', newest } });
      // That message is gone in the meantime: what is there now has to be seen first.
      if (!sent.ok && sent.error?.statusCode !== 404) return sent.failure;
      const failed = await startAgain();
      if (sent.ok && failed === undefined) onAllRead();
      lookForMessages();
      return failed;
    });
  };

  return (
    <WhenLoaded from={loaded} what={texts.what}>
      {(first) => {
        const pages = [first, ...older];
        const messages = pages
          .flatMap((page) => page.messages)
          .map((message) => ({ ...message, isRead: marks[message.id] ?? message.isRead }));
        const damaged = pages.reduce((sum, page) => sum + page.damaged, 0);
        const after = pages.at(-1)?.after;
        const showOlder = ({ id, at }: NonNullable<MessagesAnswer['after']>) => {
          fetching.save(async () => {
            const sent = await server.send(ROUTES.messages, {
              query: {
                ...(show === 'unread' ? { show } : {}),
                after: id,
                ...(at === undefined ? {} : { afterTime: at }),
              },
            });
            if (!sent.ok) return sent.failure;
            setOlder((before) => [...before, sent.answer]);
            return undefined;
          });
        };
        const { newest } = first;
        return (
          <>
            {damaged === 0 ? null : (
              <Note kind="warning" title={texts.damaged(damaged)}>
                {texts.damagedText}
              </Note>
            )}
            {messages.length === 0 && after === undefined ? (
              show === 'unread' ? (
                <Empty>{texts.noneUnread}</Empty>
              ) : (
                <Empty title={texts.none}>{texts.noneText}</Empty>
              )
            ) : (
              <Days messages={messages} open={open} now={now} />
            )}
            {fetching.saving ? <Loading what={texts.loadingOlder} /> : null}
            {fetching.failure === undefined ? null : (
              <Problem
                failure={fetching.failure}
                title={texts.noOlder}
                actions={
                  <Button
                    onClick={() => {
                      fetching.save(startAgain);
                    }}
                  >
                    {texts.fromNewest}
                  </Button>
                }
              >
                {texts.noOlderText}
              </Problem>
            )}
            {after === undefined || fetching.saving || fetching.failure !== undefined ? null : (
              <Earlier
                onPress={() => {
                  showOlder(after);
                }}
              >
                {texts.older}
              </Earlier>
            )}
            {marking.failure === undefined ? null : <Problem failure={marking.failure} />}
            {newest === undefined || messages.every(({ isRead }) => isRead) ? null : (
              <Buttons>
                <Button
                  onClick={() => {
                    markAll(newest);
                  }}
                >
                  {texts.markAll}
                </Button>
              </Buttons>
            )}
          </>
        );
      }}
    </WhenLoaded>
  );
}

function Days(props: {
  readonly messages: readonly MessageAnswer[];
  readonly open: string | undefined;
  readonly now: Date;
}): ReactElement {
  const { messages, open, now } = props;
  const days = new Map<number, MessageAnswer[]>();
  for (const message of messages) {
    const day = startOfDay(message.at);
    const those = days.get(day);
    if (those === undefined) days.set(day, [message]);
    else those.push(message);
  }
  return (
    <>
      {[...days].map(([day, those]) => (
        <RowGroup key={day} title={capital(dayInWords(those[0]?.at ?? '', now))} indent={false}>
          {those.map((message) => (
            <Row
              key={message.id}
              href={messagePage(message.id)}
              title={titleOf(message)}
              text={aboutWhom(message)}
              quiet={message.isRead}
              current={message.id === open}
              {...(message.isRead
                ? { end: clock(message.at) }
                : { end: texts.isUnread, needsYou: true })}
            />
          ))}
        </RowGroup>
      ))}
    </>
  );
}

const countOf = ({ requests, unnamed }: MessageAnswer): number =>
  new Set(requests.map(({ ref }) => ref)).size + unnamed;
/** The same sentence as outside the app, so that somebody finds the one that their phone has shown. */
const titleOf = (message: MessageAnswer): string => outsideText(message.kind, countOf(message));

/** The person, and the first companies by their names. */
function aboutWhom(message: MessageAnswer): string {
  const companies = [...new Set(message.requests.map(({ company }) => company))];
  const named = companies.slice(0, 2);
  const more = countOf(message) - named.length;
  return [
    message.personName ?? texts.nobodyKnown,
    ...(named.length === 0 ? [] : [`${named.join(', ')}${more > 0 ? ` ${texts.more(more)}` : ''}`]),
  ].join(' · ');
}

function OneMessage(props: {
  readonly id: string;
  readonly onMark: (id: string, isRead: boolean) => void;
}): ReactElement {
  const { id, onMark } = props;
  const server = useServer();
  const now = useNow();
  const { lookForMessages } = useAccount();
  // Opening it marks it as read.
  const loaded = useAnswer(ROUTES.openMessage, { params: { messageId: id } });
  const { failure, save } = useSaving();
  const [isUnread, setIsUnread] = useState(false);
  const [showsAll, setShowsAll] = useState(false);
  const isThere = loaded.state === 'there';
  useEffect(() => {
    if (!isThere) return;
    onMark(id, true);
    lookForMessages();
    // Once for each message, and not each time that the page is drawn.
  }, [isThere, id, lookForMessages]);

  if (loaded.state === 'failed' && loaded.error?.statusCode === 404) {
    return <PageTitle lead={texts.goneText}>{texts.gone}</PageTitle>;
  }
  if (loaded.state === 'failed' && loaded.error?.reason === 'unreadable') {
    return <PageTitle lead={texts.unreadableText}>{texts.unreadable}</PageTitle>;
  }
  if (loaded.state !== 'there') {
    return (
      <>
        <PageTitle>{texts.title}</PageTitle>
        <WhenLoaded from={loaded} what={texts.oneWhat}>
          {() => null}
        </WhenLoaded>
      </>
    );
  }
  const message = loaded.answer;
  const { personId, personName, requests, unnamed, why } = message;
  const more = why ?? texts.says[message.kind];
  const next = nextOf(message);
  const markUnread = () => {
    save(async () => {
      const sent = await server.send(ROUTES.markMessage, {
        params: { messageId: id },
        body: { as: 'unread' },
      });
      if (!sent.ok) return sent.failure;
      setIsUnread(true);
      onMark(id, false);
      lookForMessages();
      return undefined;
    });
  };
  return (
    <>
      <PageTitle lead={texts.about(personName ?? texts.nobodyKnown, moment(message.at, now))}>
        {titleOf(message)}
      </PageTitle>
      {more === undefined ? null : <p>{more}</p>}
      {requests.length === 0 ? null : (
        <Section title={texts.companies}>
          <Rows>
            {(showsAll ? requests : requests.slice(0, SHOWN)).map(
              ({ ref, company, about, isOpen }) => (
                <Row
                  key={`${about} ${ref}`}
                  href={`${pageOf.companies(personId)}/${ref}`}
                  title={company}
                  end={isOpen ? texts.toDo : texts.nothingToDo}
                  needsYou={isOpen}
                />
              ),
            )}
          </Rows>
          <ShowAll
            isCut={!showsAll && requests.length > SHOWN}
            onPress={() => {
              setShowsAll(true);
            }}
          >
            {texts.showAll(requests.length)}
          </ShowAll>
        </Section>
      )}
      {unnamed === 0 ? null : <SmallText>{texts.unnamed(unnamed)}</SmallText>}
      <Buttons>
        <AppLink href={next.href} className="ui-button ui-button-main">
          {next.label}
        </AppLink>
        {isUnread ? null : <Button onClick={markUnread}>{texts.markUnread}</Button>}
      </Buttons>
      <Outcome>{isUnread ? texts.isUnreadAgain : undefined}</Outcome>
      {failure === undefined ? null : <Problem failure={failure} />}
      <SmallText>{texts.reading}</SmallText>
    </>
  );
}

/** A message about many letters can have hundreds of companies. */
const SHOWN = 20;

/** Where somebody goes on from a message of each kind. All others lead to the overview. */
const LEADS: Partial<Record<EventKind, 'letters' | 'sent' | 'mailbox' | 'hold'>> = {
  letters_ready: 'letters',
  reminder_ready: 'letters',
  request_overdue: 'letters',
  batch_sent: 'sent',
  credentials_failed: 'mailbox',
  work_on_hold: 'hold',
};

function nextOf({ kind, personId }: MessageAnswer): {
  readonly href: string;
  readonly label: string;
} {
  const where = LEADS[kind] ?? 'overview';
  return {
    label: texts.goTo[where],
    href: where === 'hold' ? `${ON_HOLD}/${personId}` : pageOf[where](personId),
  };
}
