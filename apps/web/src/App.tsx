import { useState, type ReactElement } from 'react';
import { AccountPage } from './auth/account-page.js';
import { ACCOUNT } from './auth/address.js';
import type { OtherTabs } from './auth/tabs.js';
import { texts as authTexts } from './auth/texts.js';
import { useAccount } from './navigation/account.js';
import { Overview } from './navigation/overview.js';
import { ownPerson } from './navigation/people.js';
import { SignedIn } from './navigation/signed-in.js';
import { texts as frameTexts } from './navigation/texts.js';
import { NewSetUp, SetUpOf } from './onboarding/set-up.js';
import { texts as setUpTexts } from './onboarding/texts.js';
import { Pages, type Screen } from './pages/pages.js';
import type { Fetch } from './server/send.js';

/** The address of every screen. If two fit, the one that comes first is shown. */
const screens: readonly Screen[] = [
  { address: '/', title: frameTexts.start, show: () => <Start /> },
  { address: ACCOUNT, title: authTexts.account, show: () => <AccountPage /> },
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
];

export function App(props: {
  /** The browser's own, or that of the pretend server. */
  readonly fetch: Fetch;
  readonly tabs: OtherTabs;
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
