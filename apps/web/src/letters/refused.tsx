import type { ReactElement } from 'react';
import { minutesOf } from '../auth/refusal.js';
import type { Sent } from '../server/send.js';
import { Note, Problem } from '../ui/index.js';
import { texts } from './texts.js';

export type No = Extract<Sent<unknown>, { ok: false }>;

/** Undefined for a reason that no press about letters should get. `NotSaid` has them. */
function sentenceFor(reason: string): string | undefined {
  const known: Readonly<Record<string, string>> = texts.refused;
  return Object.hasOwn(known, reason) ? known[reason] : undefined;
}

/** Why the server did not do something with letters. `title` says what did not happen. */
export function Refused(props: { readonly no: No; readonly title: string }): ReactElement {
  const { no, title } = props;
  const { error } = no;
  const says =
    error?.reason === 'wait'
      ? texts.wait(minutesOf(error.details.seconds))
      : error?.statusCode === 429
        ? texts.wait(minutesOf(undefined))
        : error?.reason === undefined
          ? undefined
          : sentenceFor(error.reason);
  if (says === undefined) return <Problem failure={no.failure} title={title} />;
  return (
    <Note kind="error" title={title}>
      <p>{says}</p>
    </Note>
  );
}
