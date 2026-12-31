import type { ReactElement } from 'react';
import { mapStatus } from '@unlisted/core';
import { Pages, type Screen } from './pages/pages.js';
import { DoorFrame, PageTitle } from './ui/index.js';

/** The address of every screen. The real ones are tracked as task issues (onboarding, review, dashboard). */
const screens: readonly Screen[] = [{ address: '/', title: 'Start', show: () => <Placeholder /> }];

export function App(): ReactElement {
  return <Pages screens={screens} />;
}

/** Stands for the first page until there is one. */
function Placeholder(): ReactElement {
  const example = mapStatus({
    upstreamState: 'sent',
    hasFormSheet: false,
    ownPhoneCompany: false,
    byHandOnly: false,
    answer: 'not_sent',
    reminder: 'not_written',
    reminderAfterDays: 30,
    regulator: null,
  });
  return (
    <DoorFrame>
      <PageTitle lead="Ask data brokers to remove your information, and keep track of their replies.">
        Unlisted
      </PageTitle>
      {example.kind === 'mapped' ? <p data-testid="example-status">{example.label}</p> : null}
    </DoorFrame>
  );
}
