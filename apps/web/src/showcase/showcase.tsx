import { useEffect, useMemo, useState, type ReactElement } from 'react';
import {
  AppLink,
  BrowserThemeStore,
  Button,
  Buttons,
  Card,
  Checkbox,
  Choices,
  Columns,
  DataTable,
  DateRow,
  DayList,
  Days,
  Details,
  Command,
  DoorFrame,
  DoorSteps,
  Earlier,
  Empty,
  EventCards,
  EventLine,
  EventNotes,
  Facts,
  Frame,
  HistoryHead,
  LetterSheetOf,
  LetterText,
  LetterTools,
  LifeLine,
  LinkList,
  ListPart,
  Loading,
  MailLink,
  Note,
  Numbered,
  PageTitle,
  Press,
  Presses,
  PlainList,
  PlainText,
  Problem,
  Progress,
  Question,
  Row,
  RowGroup,
  RowPart,
  Rows,
  Said,
  SearchField,
  Section,
  Segments,
  SelectField,
  ShowAll,
  SmallText,
  StatusLabel,
  Steps,
  Switch,
  TextArea,
  TextField,
  TheirWords,
  ThemeSwitch,
  TitleWithSteps,
  ToCopy,
  TrackChart,
  TrackGroup,
  TrackLegend,
  TrackRow,
  useTheme,
  type Place,
} from '../ui/index.js';

/**
 * A page for developers with every shared part, reached with `npm run dev:web` at `/parts.html`. The build for
 * users does not have it. All names are made up. It is no screen of the app.
 */
export function Showcase(): ReactElement {
  const shown = useHash();
  if (shown === 'door') return <Door />;
  const [name, Page] = PAGES[shown] ?? PAGES['fields'] ?? ['', () => <p />];
  const wide = shown === 'overview';
  return (
    <Frame
      person={{ name: 'Alex Example', role: 'You' }}
      others={[
        { href: '#other', name: 'Robin Example', says: '1 thing to do' },
        { href: '#another', name: 'Sam Example', says: 'only to look at' },
      ]}
      addPerson="#add"
      places={PLACES}
      foot={FOOT}
      current={wide ? '#overview' : '#list'}
    >
      <Columns
        width={wide ? 'wide' : 'narrow'}
        list={wide ? <Overview /> : <List shown={shown} />}
        pane={{ name, back: { href: '#list', label: 'Parts' }, open: shown in PAGES && !wide }}
      >
        <Page key={shown} />
      </Columns>
    </Frame>
  );
}

const PLACES: readonly Place[] = [
  { href: '#overview', label: 'Overview', icon: 'home', count: '4 to do', badge: '4' },
  {
    href: '#check',
    label: 'Check and send',
    shortLabel: 'Check',
    icon: 'letter',
    count: '12 letters',
    badge: '12',
  },
  {
    href: '#companies',
    label: 'Companies',
    icon: 'list',
    count: '41',
    places: [
      { href: '#needs', label: 'Needs you', icon: 'needsYou', count: '15' },
      { href: '#complain', label: 'You can complain', icon: 'flag', count: '1' },
      { href: '#waiting', label: 'Waiting for them', icon: 'waiting', count: '17' },
      { href: '#say', label: 'They say resolved', icon: 'reply', count: '7' },
      { href: '#closed', label: 'Closed', icon: 'closed', count: '1' },
    ],
  },
  { href: '#sent', label: 'Sent letters', shortLabel: 'Sent', icon: 'sent' },
];
const FOOT: readonly Place[] = [
  { href: '#inbox', label: 'Messages', icon: 'bell', count: '3 unread', badge: '3', top: true },
  { href: '#list', label: 'Parts', icon: 'settings', top: true },
  { href: '#admin', label: 'Admin', icon: 'shield' },
];

const PAGES: Readonly<Record<string, readonly [name: string, page: () => ReactElement]>> = {
  fields: ['Fields', () => <Fields />],
  choices: ['Choices and switches', () => <ChoicesPage />],
  notes: ['Notes and failures', () => <Notes />],
  rows: ['Cards, rows and the table', () => <RowsPage />],
  letters: ['Letters', Letters],
  states: ['Empty, loading, status', () => <States />],
  dialogs: ['Buttons and dialogs', () => <Dialogs />],
  time: ['Lines of time', () => <Time />],
  overview: [
    'Check 12 letters',
    () => <PageTitle lead="None has gone yet.">Check 12 letters</PageTitle>,
  ],
};

function useHash(): string {
  const read = () => window.location.hash.slice(1);
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const changed = () => {
      setHash(read());
    };
    window.addEventListener('hashchange', changed);
    return () => {
      window.removeEventListener('hashchange', changed);
    };
  }, []);
  return hash;
}

function List({ shown }: { readonly shown: string }): ReactElement {
  return (
    <>
      <PageTitle lead="For developers.">Parts</PageTitle>
      <RowGroup title="Within a page" count={7}>
        {Object.entries(PAGES)
          .filter(([key]) => key !== 'overview')
          .map(([key, [name]]) => (
            <Row key={key} compact href={`#${key}`} title={name} current={key === shown} />
          ))}
      </RowGroup>
      <RowGroup title="Whole pages">
        <Row compact href="#overview" title="A wide list" end="Look" needsYou />
        <Row compact href="#door" title="Before signing in" end="2" />
      </RowGroup>
    </>
  );
}

function Overview(): ReactElement {
  return (
    <>
      <PageTitle lead="For 15 of your 41 companies. The other 26 need nothing from you.">
        4 things to do
      </PageTitle>
      <Problem
        failure={{ kind: 'answer', status: 500, body: { problemCode: 'APP-01' } }}
        title="Unlisted could not look for replies today"
        actions={<Button>Try again</Button>}
      >
        Nothing was sent and nothing is lost. What you see here is from yesterday.
      </Problem>
      <Rows>
        <Row
          href="#overview"
          icon="letter"
          needsYou
          title="Check 12 letters"
          text="1 answer, 2 reminders and 9 first letters. Nothing goes until you have looked."
          current
        />
        <Row
          href="#overview"
          icon="reply"
          needsYou
          title="Read a reply from Example Contacts"
          text="Unlisted cannot tell what they mean."
        />
        <Row
          href="#overview"
          icon="form"
          needsYou
          title="Fill in the form of Example Search"
          text="They take requests only there. The text is ready to copy."
        />
      </Rows>
    </>
  );
}

function Fields(): ReactElement {
  const [name, setName] = useState('');
  const [others, setOthers] = useState('alex.old@example.org');
  const [country, setCountry] = useState('AU');
  const [find, setFind] = useState('');
  return (
    <>
      <PageTitle lead="Each has a label, and a hint or a reason why it needs none.">
        Fields
      </PageTitle>
      <TextField
        label="Full name"
        hint="Your full name, as these companies would know it. It is how they find you in their records."
        value={name}
        onChange={setName}
        error={name === '' ? 'Enter the full name, as companies would know it.' : undefined}
      />
      <TextArea
        label="Other email addresses"
        hint="Old or second addresses that companies may have about you. Put one on each line."
        below="Each letter names them."
        rows={2}
        value={others}
        onChange={setOthers}
      />
      <SelectField
        label="Country"
        hint={{ noneBecause: 'The word says it.' }}
        value={country}
        options={[
          { value: 'AU', label: 'Australia' },
          { value: 'NZ', label: 'New Zealand' },
        ]}
        onChange={setCountry}
      />
      <TextField
        label="App password"
        type="password"
        hint="A code of 16 letters that works only for this. Unlisted keeps it encrypted."
        value="made-up"
        onChange={() => undefined}
        error={{ sentence: 'The mailbox did not accept this password.', code: 'APP-01' }}
      />
      <Numbered
        steps={[
          'Open the page for app passwords.',
          'Copy the code.',
          'Paste it into the field above.',
        ]}
      />
      <Section title="Finding something">
        <SearchField label="Find a company" value={find} onChange={setFind} />
      </Section>
    </>
  );
}

function ChoicesPage(): ReactElement {
  const store = useMemo(() => new BrowserThemeStore(() => window.localStorage), []);
  const [theme, chooseTheme] = useTheme(store, document.documentElement);
  const [kept, setKept] = useState('year');
  const [months, setMonths] = useState('6');
  const [show, setShow] = useState('all');
  const [keep, setKeep] = useState(true);
  const [names, setNames] = useState(false);
  const [agreed, setAgreed] = useState(false);
  return (
    <>
      <PageTitle>Choices and switches</PageTitle>
      <Section title="Light or dark">
        <ThemeSwitch choice={theme} onChoose={chooseTheme} />
      </Section>
      <Section title="Replies">
        <Switch label="Keep the text of replies" checked={keep} onChange={setKeep} />
        <Switch
          label="Say which company, and for whom"
          small="In messages outside Unlisted."
          checked={names}
          onChange={setNames}
        />
        <Choices
          question="How long replies are kept"
          value={kept}
          onChange={setKept}
          options={[
            { value: 'year', label: 'For 12 months' },
            {
              value: 'other',
              label: 'For another time',
              more: (
                <SelectField
                  label="How long"
                  hint={{ noneBecause: 'The question above says it.' }}
                  value={months}
                  onChange={setMonths}
                  options={[
                    { value: '3', label: '3 months' },
                    { value: '6', label: '6 months' },
                  ]}
                />
              ),
            },
            {
              value: 'own',
              label: 'Until I remove them',
              small: 'They go when you switch this off.',
            },
          ]}
        />
      </Section>
      <Section title="Agreement">
        <Segments
          question="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: 'All' },
            { value: 'new', label: 'Unread 3' },
          ]}
        />
        <Checkbox
          label="I agree to this"
          small="You can take it back at any time."
          checked={agreed}
          onChange={setAgreed}
          error={agreed ? undefined : 'Without your agreement no letter can be written.'}
        />
      </Section>
    </>
  );
}

function Notes(): ReactElement {
  return (
    <>
      <PageTitle up={{ href: '#list', label: 'Parts' }}>Notes and failures</PageTitle>
      <Note>Nobody gets an account without an invitation.</Note>
      <Note kind="done">
        <b>It works.</b> No mail was sent.
      </Note>
      <Note
        kind="stopped"
        title="You stopped the letters on 30 December"
        actions={<Button>Agree again</Button>}
      >
        <p>Nothing goes to any company in your name.</p>
      </Note>
      <Note kind="warning" title="These addresses do not work here">
        <p>You can use a different address, or send the letters yourself.</p>
      </Note>
      <Problem failure={{ kind: 'answer', status: 500, body: { problemCode: 'APP-01' } }} />
      <Problem failure={{ kind: 'answer', status: 503, body: {} }} />
      <Problem
        failure={{ kind: 'no-answer' }}
        title="These settings cannot be shown right now"
        actions={<Button>Try again</Button>}
      />
    </>
  );
}

function RowsPage(): ReactElement {
  return (
    <>
      <PageTitle>Cards, rows and the table</PageTitle>
      <Rows>
        <Row
          href="#rows"
          icon="person"
          title="Alex Example"
          text="alex@example.org"
          end="Admin, you"
        />
        <Row href="#rows" icon="person" title="Robin Example" text="robin@example.org" />
        <Row title="Mail server" text="mail.example.org" end="Refused" needsYou />
      </Rows>
      <Section title="Background work">
        <DataTable
          name="Background work"
          columns={['What', 'State', 'Last time', 'Next']}
          rows={[
            {
              key: 'replies',
              cells: ['Looking for replies', 'Waiting', 'Today, 8:12 am', 'Tomorrow, about 8 am'],
              look: true,
            },
            {
              key: 'letters',
              cells: [
                'Writing letters',
                'Waiting',
                '28 December, 9:03 am',
                '4 January, about 9 am',
              ],
            },
          ]}
        />
      </Section>
      <Section title="Then">
        <PlainList points={['Letters that wait have to be checked again.', 'Nothing is lost.']} />
      </Section>
      <Section title="Sign-in service">
        <Facts
          facts={[
            { name: 'Address', value: 'https://auth.example.org/application/o/unlisted/' },
            { name: 'Secret', value: 'Set. It is never shown.' },
          ]}
        />
      </Section>
      <Card look="soft">
        <strong>What does it mean?</strong>
        <Buttons>
          <Button look="main">Save</Button>
        </Buttons>
      </Card>
      <Card>
        <LetterText>
          <p>To whom it may concern,</p>
          <p>
            I am <mark>Alex Example</mark>. This is my own request about my own personal
            information.
          </p>
        </LetterText>
      </Card>
      <Details summary="Details for experts">
        <Facts facts={[{ name: 'Reference', value: 'req-00000000' }]} />
      </Details>
    </>
  );
}

/** So much of the width is before today. */
const TODAY = 70;

function Time(): ReactElement {
  const [open, setOpen] = useState(true);
  const [short, setShort] = useState<'short' | 'complete'>('short');
  const track = {
    from: 10,
    to: TODAY,
    ahead: 78,
    signs: [
      { sign: 'went', at: 10 },
      { sign: 'wrote', at: 30 },
      { sign: 'reminded', at: 50 },
      { sign: 'complain', at: 78 },
    ],
    label: '6 Jan',
  } as const;
  const letter = {
    key: 'letter',
    sign: 'went',
    title: 'The first letter went',
    small: 'To privacy@example.org',
    date: '5 Dec 2026',
    children: <PlainText text={'To Example Records,\n\nPlease delete what you hold about me.'} />,
  } as const;
  const reply = {
    key: 'reply',
    sign: 'wrote',
    title: 'They say it is done',
    date: '18 Dec 2026',
  } as const;
  return (
    <>
      <PageTitle>Lines of time</PageTitle>
      <HistoryHead title="With one company">
        <Segments
          question="How much of it"
          value={short}
          options={[
            { value: 'short', label: 'Compact' },
            { value: 'complete', label: 'Complete' },
          ]}
          onChange={setShort}
        />
      </HistoryHead>
      <LifeLine
        says="In 6 days, on 6 January: you can complain."
        from="Went 5 Dec"
        to="6 Jan"
        track={{ ...track, label: undefined, big: true, now: TODAY }}
      />
      <Earlier
        onPress={() => {
          setShort('complete');
        }}
      >
        1 earlier, since 5 December
      </Earlier>
      <EventCards events={[reply]} />
      <EventLine
        items={[
          { what: 'event', ...letter },
          { what: 'pause', key: 'pause', says: '2 months later' },
          { what: 'event', ...reply },
          { what: 'today', key: 'today', date: 'Today', says: '13 days since then' },
          { what: 'next', key: 'next', sign: 'complain', date: '6 Jan 2027', says: 'In 6 days.' },
        ]}
      />
      <EventNotes notes={[{ date: '5 Dec 2026', text: 'made-up note' }]} />
      <DayList
        days={[
          {
            name: 'Yesterday',
            lines: [
              { key: 'one', time: '8:12 am', says: 'Looked for replies', look: 'Did not work:' },
              { key: 'two', time: '7:03 am', says: 'Wrote letters' },
            ],
          },
        ]}
      />
      <ListPart title="The next dates">
        <Rows>
          <DateRow
            href="#time"
            date="6 January"
            when="in 6 days"
            who="4 companies"
            what="Then you can complain"
            track={{ ...track, label: undefined }}
          />
        </Rows>
        <ShowAll
          isCut
          onPress={() => {
            setOpen(true);
          }}
        >
          Show all 6 dates
        </ShowAll>
      </ListPart>
      <TrackLegend
        name="What the signs mean"
        signs={[
          { sign: 'went', says: 'Letter went' },
          { sign: 'reminder', says: 'Reminder is due' },
        ]}
      />
      <TrackChart months={[{ at: 40, name: 'Dec' }]} today={{ at: TODAY, name: 'Today' }}>
        <RowGroup title="Waiting" icon="waiting" hint="They have time to answer." count={3} bare>
          <Rows>
            <TrackRow
              href="#time"
              title="Example Records"
              text="You can complain from 6 January"
              track={track}
              noTrack="not sent yet"
              current={false}
            />
            <TrackGroup
              title="2 companies"
              text="Draft ready"
              track={undefined}
              noTrack="not sent yet"
              open={open}
              onPress={() => {
                setOpen(!open);
              }}
            >
              <Row compact href="#time" title="Sample Directory" />
              <Row compact href="#time" title="Made-up Data" />
            </TrackGroup>
          </Rows>
        </RowGroup>
      </TrackChart>
      <RowGroup title="They say resolved" icon="reply" bare>
        <RowPart title="They say they hold nothing" count={1}>
          <Rows>
            <Row compact href="#time" title="Placeholder Records" end="answered 18 Dec" />
          </Rows>
        </RowPart>
      </RowGroup>
      <Section title="Short links">
        <LinkList links={[{ href: '#time', label: 'Example Records' }]} />
        <SmallText>This page is still being built.</SmallText>
      </Section>
    </>
  );
}

function Letters(): ReactElement {
  const [at, setAt] = useState(0);
  return (
    <>
      <TitleWithSteps at={at} count={3} onStep={setAt}>
        <PageTitle>A letter, and what stands around it</PageTitle>
      </TitleWithSteps>
      <LetterTools>
        <Switch label="Mark what it says about you" checked onChange={() => undefined} />
        <Button>Set this one aside</Button>
      </LetterTools>
      <TheirWords title="What they wrote on 28 December">
        <p>Please send us your date of birth.</p>
      </TheirWords>
      <LetterSheetOf
        facts={[
          { name: 'To', value: 'Example Records' },
          { name: 'Law', hint: 'It follows from where you live.', value: 'UK GDPR' },
        ]}
        text="I am Alex Example. Please delete what you hold about me."
        marked={['Alex Example']}
      />
      <Section title="On their way">
        <Progress label="Letters that have gone" done={6} of={11} />
        <Rows name="Each letter">
          <Row compact title="Example Records" endIcon="check" end="Went" />
          <Row compact title="Sample Directory" end="Not yet" quiet />
          <Row compact title="Made-up Data" end="Set aside" out />
        </Rows>
      </Section>
      <Days
        title="What comes next"
        days={[{ day: '9 January', until: 'in 9 days', text: '1 company: a reminder is written.' }]}
      />
      <Steps
        steps={[
          {
            title: 'Send the letter from your own mail',
            children: (
              <>
                <MailLink to="privacy@example.org" subject="Request" text="Please delete it.">
                  Open in my mail program
                </MailLink>
                <ToCopy
                  pieces={[
                    { name: 'Address', text: 'privacy@example.org' },
                    { name: 'Letter', text: 'Please delete what you hold about me.', long: true },
                  ]}
                />
              </>
            ),
          },
          { title: 'Say when it went', children: <Button look="main">I sent it</Button> },
        ]}
      />
    </>
  );
}

function States(): ReactElement {
  return (
    <>
      <PageTitle>Empty, loading, status</PageTitle>
      <StatusLabel
        status={{
          kind: 'mapped',
          bucket: 'waiting_on_broker',
          label: 'Sent and waiting',
          note: 'We wait 30 days before a reminder.',
        }}
      />
      <StatusLabel status={{ kind: 'mapped', bucket: 'needs_you', label: 'Draft ready' }} />
      <StatusLabel status={{ kind: 'unmapped', upstreamState: 'made-up' }} />
      <Section title="Nothing yet">
        <Empty title="No messages yet" action={<Button look="link">Add a way</Button>}>
          Whenever something happens with a request, it stands here.
        </Empty>
      </Section>
      <Section title="Loading">
        <Loading what="the settings" />
      </Section>
    </>
  );
}

function Dialogs(): ReactElement {
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState<string>();
  return (
    <>
      <PageTitle>Buttons and dialogs</PageTitle>
      <Buttons>
        <Button
          look="main"
          size="big"
          onClick={() => {
            setAsking(true);
          }}
        >
          Send 12 letters...
        </Button>
        <Button icon="plus">Add a way</Button>
        <Button size="small" icon="copy">
          Copy
        </Button>
        <Button disabled>Later</Button>
        <Button offBecause="town-missing">Finish</Button>
        <Button look="link">Check now</Button>
      </Buttons>
      <p id="town-missing" tabIndex={-1}>
        “Finish” is off, because the town is missing.
      </p>
      <Presses name="What do they mean?">
        <Press
          label="They refuse"
          does="No reminder goes to them."
          onPress={() => {
            setSaid('They refuse');
          }}
        />
        <Press
          label="I am not sure"
          does="The next reminder that is due comes again."
          onPress={() => {
            setSaid('I am not sure');
          }}
        />
      </Presses>
      <Section title="Links">
        <AppLink href="https://example.org/" outside>
          Their form
        </AppLink>
      </Section>
      {asking ? (
        <Question
          wide
          title="Send 12 letters in Alex Example’s name?"
          yes="Send 12 letters"
          onYes={() => {
            setAsking(false);
            setSaid('This is only an example. Nothing was sent.');
          }}
          onClose={() => {
            setAsking(false);
          }}
        >
          <Facts
            facts={[
              { name: 'What goes', value: '1 answer, 2 reminders and 9 first letters.' },
              { name: 'No way back', value: 'Once sending starts, nobody can stop it.' },
            ]}
          />
          <TextField
            label="Your password"
            type="password"
            hint="To be sure that it is you."
            value=""
            onChange={() => undefined}
          />
        </Question>
      ) : null}
      <Said>{said}</Said>
    </>
  );
}

function Door(): ReactElement {
  const [email, setEmail] = useState('');
  return (
    <DoorFrame
      aside={<DoorSteps name="First start" steps={['The code', 'Your account']} current={1} />}
    >
      <PageTitle>Sign in</PageTitle>
      <TextField
        label="Email address"
        hint={{ noneBecause: 'Everybody knows it.' }}
        type="email"
        autoComplete="username"
        value={email}
        onChange={setEmail}
      />
      <TextField
        label="Password"
        hint={{ noneBecause: 'Everybody knows it.' }}
        type="password"
        autoComplete="current-password"
        value=""
        onChange={() => undefined}
      />
      <Buttons>
        <Button look="main" size="big" wide>
          Sign in
        </Button>
      </Buttons>
      <p>
        <AppLink href="#list">I forgot my password</AppLink>
      </p>
      <Command>docker compose logs unlisted</Command>
    </DoorFrame>
  );
}
