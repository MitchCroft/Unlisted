import type { ReactElement } from 'react';
import { mapStatus } from '@unlisted/core';

/** Placeholder shell. The real screens are tracked as task issues (onboarding, review, dashboard). */
export function App(): ReactElement {
  const example = mapStatus({ upstreamState: 'sent', answerQueued: false, hasFormSheet: false });
  return (
    <main>
      <h1>Unlisted</h1>
      <p>Ask data brokers to remove your information, and keep track of their replies.</p>
      {example.kind === 'mapped' ? <p data-testid="example-status">{example.label}</p> : null}
    </main>
  );
}
