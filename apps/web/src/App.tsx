import { useState, type ReactElement } from 'react';
import { Accounts, OneAccount } from './admin/accounts.js';
import { texts as accountTexts } from './admin/accounts-texts.js';
import { InvitationsPage } from './admin/invitations.js';
import { texts as invitationTexts } from './admin/invitations-texts.js';
import { PeopleOnHold, PersonOnHold } from './admin/on-hold.js';
import { StartCheck } from './admin/start-check.js';
import { Servers } from './admin/servers.js';
import { texts as serverTexts } from './admin/servers-texts.js';
import { SignInSettings } from './admin/sign-in-settings.js';
import { texts as signInTexts } from './admin/sign-in-settings-texts.js';
import { texts as checkTexts } from './admin/start-check-texts.js';
import { texts as adminTexts } from './admin/texts.js';
import { OwnTrail, PersonTrail } from './audit/trail.js';
import { texts as auditTexts } from './audit/texts.js';
import { AccountPage } from './auth/account-page.js';
import { ACCOUNT, OWN_SIGN_INS } from './auth/address.js';
import type { LeaveTo } from './auth/leave-to.js';
import type { OtherTabs } from './auth/tabs.js';
import { texts as authTexts } from './auth/texts.js';
import { Companies } from './dashboard/companies.js';
import { Overview } from './dashboard/overview.js';
import { texts as dashboardTexts } from './dashboard/texts.js';
import { LettersByHand } from './letters/by-hand.js';
import { SentLetters } from './letters/sent.js';
import { texts as letterTexts } from './letters/texts.js';
import type { LinkInAddress } from './links/link-in-address.js';
import { useAccount } from './navigation/account.js';
import { CHECK_LETTERS, COMPLAIN, GROUPS, ownPerson, pageOf } from './navigation/people.js';
import {
  ACCOUNTS,
  INVITATIONS,
  ON_HOLD,
  SERVERS,
  SIGN_IN,
  START_CHECK,
  nameOfGroup,
} from './navigation/places.js';
import { SignedIn } from './navigation/signed-in.js';
import { texts as frameTexts } from './navigation/texts.js';
import { MESSAGES, MESSAGES_OUTSIDE, messagePage } from './notifications/address.js';
import { MessagesPage } from './notifications/messages.js';
import { texts as messageTexts } from './notifications/messages-texts.js';
import { MessagesOutside } from './notifications/outside.js';
import { texts as outsideTexts } from './notifications/outside-texts.js';
import { NewSetUp, SetUpOf } from './onboarding/set-up.js';
import { texts as setUpTexts } from './onboarding/texts.js';
import { Pages, type Screen } from './pages/pages.js';
import { UnknownPage } from './pages/unknown-page.js';
import { Runs } from './request/runs.js';
import { texts as requestTexts } from './request/texts.js';
import { CheckLetters } from './review/check.js';
import { texts as reviewTexts } from './review/texts.js';
import type { Fetch } from './server/send.js';

/** The address of every screen. If two fit, the one that comes first is shown. */
const screens: readonly Screen[] = [
  { address: '/', title: frameTexts.start, show: () => <Start /> },
  { address: ACCOUNT, title: authTexts.account, show: () => <AccountPage /> },
  { address: OWN_SIGN_INS, title: auditTexts.ownTitle, show: () => <OwnTrail /> },
  { address: MESSAGES, title: messageTexts.title, show: () => <MessagesPage /> },
  {
    address: messagePage(':message'),
    title: messageTexts.title,
    beside: true,
    show: ({ message = '' }) => <MessagesPage open={message} />,
  },
  { address: MESSAGES_OUTSIDE, title: outsideTexts.title, show: () => <MessagesOutside /> },
  { address: '/people/new', title: setUpTexts.titleOther, show: () => <NewSetUp /> },
  {
    address: '/people/:person',
    title: frameTexts.overview,
    show: ({ person = '' }) => <Overview personId={person} />,
  },
  {
    address: '/people/:person/set-up',
    title: setUpTexts.tabTitle,
    show: ({ person = '' }) => <SetUpOf personId={person} />,
  },
  {
    address: '/people/:person/history',
    title: requestTexts.runsTitle,
    show: ({ person = '' }) => <Runs personId={person} />,
  },
  {
    address: pageOf.whoDidWhat(':person'),
    title: auditTexts.title,
    show: ({ person = '' }) => <PersonTrail personId={person} />,
  },
  { address: START_CHECK, title: checkTexts.tab, show: () => <StartCheck /> },
  { address: ACCOUNTS, title: accountTexts.title, show: () => <Accounts /> },
  {
    address: `${ACCOUNTS}/:account`,
    title: accountTexts.title,
    show: ({ account = '' }) => <OneAccount key={account} accountId={account} />,
  },
  { address: INVITATIONS, title: invitationTexts.title, show: () => <InvitationsPage /> },
  { address: SIGN_IN, title: signInTexts.title, show: () => <SignInSettings /> },
  { address: SERVERS, title: serverTexts.title, show: () => <Servers /> },
  { address: ON_HOLD, title: adminTexts.title, show: () => <PeopleOnHold /> },
  {
    address: `${ON_HOLD}/:held`,
    title: adminTexts.title,
    show: ({ held = '' }) => <PersonOnHold key={held} personId={held} />,
  },
  {
    address: pageOf.letters(':person'),
    title: reviewTexts.tab,
    show: ({ person = '' }) => <CheckLetters personId={person} />,
  },
  {
    address: pageOf.lettersByHand(':person'),
    title: letterTexts.byHandTab,
    show: ({ person = '' }) => <LettersByHand personId={person} />,
  },
  {
    address: pageOf.letterByHand(':person', ':letter'),
    title: letterTexts.byHandTab,
    beside: true,
    show: ({ person = '', letter = '' }) => <LettersByHand personId={person} open={letter} />,
  },
  {
    address: pageOf.letter(':person', ':letter'),
    title: reviewTexts.tab,
    beside: true,
    show: ({ person = '', letter = '' }) => <CheckLetters personId={person} open={letter} />,
  },
  {
    address: pageOf.sent(':person'),
    title: letterTexts.sentTab,
    show: ({ person = '' }) => <SentLetters personId={person} />,
  },
  {
    address: pageOf.sentLetter(':person', ':letter'),
    title: letterTexts.sentTab,
    beside: true,
    show: ({ person = '', letter = '' }) => <SentLetters personId={person} open={letter} />,
  },
  {
    address: '/people/:person/companies',
    title: frameTexts.companies,
    show: ({ person = '' }) => <Companies personId={person} />,
  },
  ...GROUPS.flatMap((group): Screen[] => [
    {
      address: pageOf.group(':person', group),
      title: nameOfGroup(group),
      show: ({ person = '' }) => <Companies personId={person} group={group} />,
    },
    {
      address: `${pageOf.group(':person', group)}/:request`,
      title: dashboardTexts.tabCompany,
      beside: true,
      show: ({ person = '', request = '' }) => (
        <Companies personId={person} group={group} open={request} />
      ),
    },
  ]),
  {
    address: '/people/:person/companies/:request',
    title: dashboardTexts.tabCompany,
    beside: true,
    show: ({ person = '', request = '' }) => <Companies personId={person} open={request} />,
  },
  // Last of those with two parts, because it takes whatever none of them has.
  {
    address: '/people/:person/:open',
    title: frameTexts.overview,
    beside: true,
    show: ({ person = '', open = '' }) =>
      OPENS_BESIDE.test(open) ? <Overview personId={person} open={open} /> : <UnknownPage />,
  },
];

/** What the overview can have open beside it. Everything else is no page. */
const OPENS_BESIDE = new RegExp(`^(req-.+|${CHECK_LETTERS}|${COMPLAIN})$`);

export function App(props: {
  /** The browser's own, or that of the pretend server. */
  readonly fetch: Fetch;
  readonly tabs: OtherTabs;
  /** Sends the browser to an address outside of the app, for the sign-in service. */
  readonly leaveTo: LeaveTo;
  /** Takes the secret of a link out of the address. It has to be there before anything is drawn. */
  readonly links: LinkInAddress;
}): ReactElement {
  return (
    <SignedIn {...props}>
      <Pages screens={screens} />
    </SignedIn>
  );
}

/** Leads whoever has nobody yet into the set-up, and everybody else to their own requests first. */
function Start(): ReactElement {
  const { people, unreadable } = useAccount();
  // As it was when the page was opened, so that the set-up goes on after the person was saved.
  const [first] = useState(() => (ownPerson(people) ?? people[0])?.id ?? unreadable[0]);
  if (first === undefined) return <NewSetUp />;
  return unreadable.includes(first) ? <SetUpOf personId={first} /> : <Overview personId={first} />;
}
