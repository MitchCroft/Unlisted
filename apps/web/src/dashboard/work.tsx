import type { ReactElement } from 'react';
import type { Overview, PersonLine, RunAnswer, Stuck } from '@unlisted/core';
import { isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { moment } from '../time/dates.js';
import { Note, WithCode } from '../ui/index.js';
import { texts, type StuckText } from './texts.js';

type Repairable = Exclude<Stuck, 'on-hold'>;

/** Where each can be repaired. */
const FIXED_AT: Partial<Record<Repairable, (personId: string) => string>> = {
  'no-details': pageOf.setUp,
  'no-consent': pageOf.setUp,
  'no-mailbox': pageOf.mailbox,
  'mailbox-refused': pageOf.mailbox,
  'reconnect-mailbox': pageOf.mailbox,
  'mailbox-not-ready': pageOf.mailbox,
  'open-question': pageOf.letters,
};

/** Why nothing goes on, and what somebody can do about it. */
export function WhyStuck(props: {
  readonly person: PersonLine;
  readonly overview: Pick<Overview, 'stuck' | 'hold'>;
  readonly now: Date;
}): ReactElement | null {
  const { person, overview, now } = props;
  const { stuck, hold } = overview;
  if (stuck === undefined) return null;
  if (stuck === 'on-hold') {
    return (
      <Note
        kind="stopped"
        title={
          hold?.since === undefined ? texts.onHold : texts.onHoldSince(moment(hold.since, now))
        }
      >
        {hold === undefined ? null : <p>{texts.whyHeld[hold.why]}</p>}
        <p>{texts.untilSettled}</p>
        <p>
          <b>{hold?.adminsWereTold === true ? texts.adminTold : texts.tellAdmin}</b>
        </p>
      </Note>
    );
  }
  const { title, text, fix }: StuckText = texts.stuck[stuck];
  const page = FIXED_AT[stuck];
  // A helper can enter the details, and everything else is for whoever added the person.
  const mayFix = isOwner(person) || (person.mayDo === 'manage' && stuck === 'no-details');
  const forOwner =
    stuck === 'no-consent'
      ? texts.onlyOwnerAgrees(person.displayName)
      : texts.onlyOwnerFixes(person.displayName);
  return (
    <Note
      kind="stopped"
      title={
        stuck === 'mailbox-stops-reading' ? <WithCode sentence={title} code="RECORD-01" /> : title
      }
      actions={
        fix === undefined || page === undefined || !mayFix ? undefined : (
          <LeadsTo personId={person.id} page={page} label={fix} />
        )
      }
    >
      <p>{text}</p>
      {fix === undefined || mayFix ? null : <p>{forOwner}</p>}
    </Note>
  );
}

/** That something is going on right now. */
export function Running(props: {
  readonly running: RunAnswer | undefined;
  /** The last look for something newer did not work. */
  readonly failed: boolean;
}): ReactElement | null {
  const { running, failed } = props;
  if (running === undefined) return null;
  const written = running.lettersWritten ?? 0;
  return (
    <>
      <div role="status">
        <Note title={running.state === 'queued' ? texts.soon : texts.running[running.kind]}>
          <p>{failed ? texts.notAgain : texts.runningText}</p>
        </Note>
      </div>
      {/* Outside of what a screen reader reads out by itself, because it changes every few seconds. */}
      {written === 0 ? null : <p className="ui-count">{texts.lettersWritten(written)}</p>}
    </>
  );
}

/** How many requests cannot be read, wherever the page shows numbers. */
export function Damaged({ count }: { readonly count: number }): ReactElement | null {
  return count === 0 ? null : (
    <Note kind="stopped" title={texts.damaged(count)}>
      <p>{texts.damagedText}</p>
    </Note>
  );
}
