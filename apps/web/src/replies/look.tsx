import { useState, type ReactElement } from 'react';
import { ROUTES, type PersonLine, type RunAnswer } from '@unlisted/core';
import { minutesOf } from '../auth/refusal.js';
import type { No } from '../letters/refused.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Note, Problem } from '../ui/index.js';
import { texts } from './texts.js';

export const isOpen = ({ state }: RunAnswer): boolean => state === 'queued' || state === 'running';

/** Nothing came that the server said, so it can have done it. */
export const isLost = ({ error }: No): boolean => error === undefined;

/** "Check now" on any page: the button, and beside it why Unlisted did not look. */
export function useLook(
  person: PersonLine,
  /** What the page knows of the last look. When it is another one, a lost answer is no question any more. */
  known: string | undefined,
  /** Shows what is so now. It may be over already. */
  onBegun: () => Promise<unknown>,
): {
  readonly button: (look: 'link' | 'plain') => ReactElement;
  readonly refused: ReactElement | null;
} {
  const server = useServer();
  const { save } = useSaving();
  const [no, setNo] = useState<{ readonly no: No; readonly known: string | undefined }>();
  if (no !== undefined && isLost(no.no) && no.known !== known) setNo(undefined);
  const press = () => {
    save(async () => {
      setNo(undefined);
      const sent = await server.send(ROUTES.lookForReplies, { params: { personId: person.id } });
      if (!sent.ok) setNo({ no: sent, known });
      // What the page knew is older than what refused it, or only the answer got lost.
      await onBegun();
      return undefined;
    });
  };
  return {
    button: (look) => (
      <Button look={look} onClick={press}>
        {texts.checkNow}
      </Button>
    ),
    refused: no === undefined ? null : <LookRefused no={no.no} person={person} />,
  };
}

function LookRefused({
  no,
  person,
}: {
  readonly no: No;
  readonly person: PersonLine;
}): ReactElement {
  const { error, failure } = no;
  if (isLost(no)) {
    return (
      <Note kind="error" title={texts.notKnownStarted}>
        <p>{texts.notKnownStartedText}</p>
      </Note>
    );
  }
  const says = error?.reason === undefined ? undefined : whyNot(error.reason);
  if (error?.reason === 'wait' || error?.statusCode === 429) {
    const seconds = error.reason === 'wait' ? error.details.seconds : undefined;
    return (
      <Note kind="stopped" title={texts.notStarted}>
        <p>{texts.again(minutesOf(seconds))}</p>
      </Note>
    );
  }
  if (says === undefined) return <Problem failure={failure} title={texts.notStarted} />;
  const { text, page, label, forOwner } = says;
  const mayFix = !forOwner || isOwner(person);
  return (
    <Note
      kind="stopped"
      title={texts.notStarted}
      actions={mayFix ? <LeadsTo personId={person.id} page={page} label={label} /> : undefined}
    >
      <p>{text}</p>
      {mayFix ? null : <p>{texts.onlyOwnerFixes(person.displayName)}</p>}
    </Note>
  );
}

function whyNot(reason: string) {
  if (reason === 'set-up-not-finished') {
    const [text, label] = [texts.setUpFirst, texts.goOnSetUp];
    return { text, page: pageOf.setUp, label, forOwner: false };
  }
  if (reason === 'mailbox-not-ready') {
    const [text, label] = [texts.mailboxFirst, texts.toMailbox];
    return { text, page: pageOf.mailbox, label, forOwner: true };
  }
  return undefined;
}
