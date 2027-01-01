import type { ReactElement, ReactNode } from 'react';
import type { Door, ProblemCode, ServiceOutcome } from '@unlisted/core';
import { Button, Buttons, Note, WithCode } from '../ui/index.js';
import { DoorPage } from './door-page.js';
import { texts } from './texts.js';

interface Says {
  readonly title: string;
  readonly lead?: string;
  readonly note?: {
    readonly kind: 'stopped' | 'error';
    readonly sentence: string;
    /** For the admin. The log has more under the same code, or under the one that it has for the cause. */
    readonly code: ProblemCode;
    readonly text: string;
  };
}

/**
 * Somebody comes back from the sign-in service and is not signed in. The page says what they can do. What
 * only whoever runs the app can change, or what would tell them about somebody else, stays unsaid.
 */
export function CameBack(props: {
  readonly outcome: ServiceOutcome;
  readonly door: Door;
  /** The button of the service. */
  readonly byService: (look: 'main' | 'plain', label?: string) => ReactNode;
  readonly onAnotherWay: () => void;
}): ReactElement {
  const { outcome, door, byService, onAnotherWay } = props;
  const service = texts.theService(door.service?.name);
  const { title, lead, note } = saysOf(outcome, service);
  const mayNotComeIn = outcome === 'no-access' || outcome === 'no-account';
  // The same account would lead here again.
  const needsAnother = mayNotComeIn || outcome === 'address-taken';
  return (
    <DoorPage title={title} lead={lead}>
      {note === undefined ? null : (
        <Note kind={note.kind} title={<WithCode sentence={note.sentence} code={note.code} />}>
          <p>{note.text}</p>
        </Note>
      )}
      {mayNotComeIn && door.needsFirstAdmin ? <p>{texts.noAdminYet}</p> : null}
      {needsAnother ? byService('plain', texts.anotherAccount) : byService('main')}
      {needsAnother ? <p className="ui-below">{texts.anotherAccountHow(service)}</p> : null}
      {door.takesPasswords ? (
        <Buttons>
          <Button look="link" onClick={onAnotherWay}>
            {door.needsFirstAdmin ? texts.enterCode : texts.anotherWay}
          </Button>
        </Buttons>
      ) : null}
    </DoorPage>
  );
}

function saysOf(outcome: ServiceOutcome, service: string): Says {
  switch (outcome) {
    case 'again': {
      const { againWhy: sentence, againText: text } = texts;
      return { title: texts.again, note: { kind: 'stopped', sentence, code: 'SIGNIN-13', text } };
    }
    case 'denied': {
      const [sentence, text] = [texts.deniedWhy(service), texts.deniedText];
      const note = { kind: 'error', sentence, code: 'SIGNIN-12', text } as const;
      return { title: texts.denied(service), note };
    }
    case 'wait':
      return { title: texts.tooMany, lead: texts.waitAnHour };
    case 'no-access':
      return { title: texts.noAccess, lead: texts.noAccessText };
    case 'no-account': {
      const { noAccount: title, noAccountLead: lead, noAccountWhy: sentence } = texts;
      const note = { kind: 'stopped', sentence, code: 'SIGNIN-06' } as const;
      return { title, lead, note: { ...note, text: texts.noAccountText } };
    }
    case 'address-taken': {
      const { addressTaken: title, addressTakenWhy: sentence, addressTakenText: text } = texts;
      return { title, note: { kind: 'stopped', sentence, code: 'SIGNIN-03', text } };
    }
    case 'not-possible': {
      // What is wrong is only in the log, so this is the code that the server gives strangers too.
      const [sentence, text] = [texts.notReady(service), texts.notPossibleText];
      return { title: texts.notPossible, note: { kind: 'error', sentence, code: 'APP-01', text } };
    }
  }
}
