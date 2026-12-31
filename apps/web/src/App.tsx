import type { ReactElement } from 'react';
import { mapStatus } from '@unlisted/core';
import { DoorFrame, PageTitle } from './ui/index.js';

/** Placeholder shell. The real screens are tracked as task issues (onboarding, review, dashboard). */
export function App(): ReactElement {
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
