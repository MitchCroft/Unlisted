import type { ReactElement } from 'react';
import type { ServiceOutcome } from '@unlisted/core';
import { Note, WithCode } from '../ui/index.js';
import { texts } from './texts.js';

/** They came back from the service, and it did not work. They are still signed in here. */
export function DidNotWork(props: {
  readonly outcome: ServiceOutcome;
  readonly service: string;
  /** What to do when it took too long. */
  readonly againText: string;
}): ReactElement | null {
  const { outcome, service, againText } = props;
  const note = (kind: 'stopped' | 'error', sentence: string, code: string, text: string) => (
    <Note kind={kind} title={<WithCode sentence={sentence} code={code} />}>
      <p>{text}</p>
    </Note>
  );
  switch (outcome) {
    case 'again':
      return note('stopped', texts.againWhy, 'SIGNIN-13', againText);
    case 'denied':
      return note('error', texts.deniedWhy(service), 'SIGNIN-12', texts.deniedText);
    case 'not-possible':
      return note('error', texts.notReady(service), 'APP-01', texts.notPossibleText);
    case 'time-unknown':
    case 'not-anew':
    case 'another-person': {
      const [sentence, text] = texts.notChosen[outcome](service);
      return note('stopped', sentence, 'SIGNIN-17', text);
    }
    case 'not-anew-to-connect': {
      const [sentence, text] = texts.notAnewToConnect(service);
      return note('stopped', sentence, 'SIGNIN-16', text);
    }
    default:
      // The others are about somebody who is not signed in here.
      return null;
  }
}
