import type { ReactElement } from 'react';
import type { ErrorAnswer } from '@unlisted/core';
import type { Sent } from '../server/send.js';
import { Note, Problem, WithCode } from '../ui/index.js';
import { texts } from './texts.js';

export type No = Extract<Sent<unknown>, { ok: false }>;

/** Why the server did not let somebody in, in words for them. The sentences in the answer are for programs. */
export function Refusal(props: {
  readonly no: No;
  /** Somebody signed in with an account. Otherwise there is none yet that anything could be wrong with. */
  readonly signingIn: boolean;
}): ReactElement {
  const { no, signingIn } = props;
  const said = no.error === undefined ? undefined : explain(no.error, signingIn);
  if (said === undefined) return <Problem failure={no.failure} />;
  const { title, text, code } = said;
  return (
    <Note
      kind="error"
      title={code === undefined ? title : <WithCode sentence={title} code={code} />}
    >
      <p>{text}</p>
    </Note>
  );
}

function explain(
  error: ErrorAnswer,
  signingIn: boolean,
): { readonly title: string; readonly text: string; readonly code?: string } | undefined {
  const { statusCode, reason, problemCode } = error;
  if (reason === 'wait') return tooMany(minutesOf(error.details.seconds));
  if (statusCode === 429) return tooMany(texts.someMinutes);
  // The server gives a 400 for what is too long to be right.
  if (signingIn && (reason === 'wrong-login' || statusCode === 400)) {
    return { title: texts.wrong, text: texts.wrongText };
  }
  if (problemCode === 'ADDRESS-01') {
    const text = texts.elsewhereText(window.location.origin);
    return { title: texts.elsewhere, text, code: problemCode };
  }
  if (statusCode === 403 && problemCode === undefined) {
    return { title: texts.loadAgain, text: texts.loadAgainText };
  }
  return undefined;
}

const tooMany = (time: string) => ({ title: texts.tooMany, text: texts.wait(time) });

/** Rounded up, so that nobody tries too early. What is in `details` can come from anywhere. */
export const minutesOf = (seconds: unknown): string =>
  typeof seconds === 'number' && Number.isFinite(seconds)
    ? texts.minutes(Math.ceil(seconds / 60))
    : texts.someMinutes;
