import type { ReactElement, ReactNode } from 'react';
import { Note } from './note.js';
import { texts } from './texts.js';

/** What came back when the app asked the server for something, and it did not work. */
export type Failure =
  /** `body` is whatever the answer held, as it was read. It is checked here. */
  | { readonly kind: 'answer'; readonly status: number; readonly body: unknown }
  /** Nothing came back: no connection, or no server. */
  | { readonly kind: 'no-answer' };

/** A sentence and the code of the problem. There can be a link in the sentence. */
export interface SentenceWithCode {
  readonly sentence: ReactNode;
  readonly code: string;
}

/**
 * The code in an answer, if there is one. It need not be in the list of this version: the page may be older
 * than the server that answered. It has to look like a code, because a proxy can answer with anything.
 */
function codeIn(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || !('problemCode' in body)) return undefined;
  const { problemCode } = body;
  if (typeof problemCode !== 'string' || problemCode.length > 40) return undefined;
  return /^[A-Z]{3,}-\d{2}$/.test(problemCode) ? problemCode : undefined;
}

function explain(failure: Failure): { sentence: string; help: string; code?: string } {
  if (failure.kind === 'no-answer') return { sentence: texts.noAnswer, help: texts.noAnswerHelp };
  const code = codeIn(failure.body);
  if (code !== undefined) {
    return { sentence: texts.wentWrong, help: texts.tryAgainWithCode, code };
  }
  if (failure.status === 503) return { sentence: texts.notReady, help: texts.notReadyHelp };
  return { sentence: texts.wentWrong, help: texts.tryAgain };
}

/** The sentence first and the code in brackets after it. One press selects the whole code. */
export function WithCode({ sentence, code }: SentenceWithCode): ReactElement {
  return (
    <>
      {sentence}{' '}
      <span className="ui-code">
        (<code>{code}</code>)
      </span>
    </>
  );
}

export interface ProblemProps {
  readonly failure: Failure;
  /** What did not work, such as "Unlisted could not look for replies today". No full stop. */
  readonly title?: string;
  /** What it means for the person, such as "Nothing was sent and nothing is lost." */
  readonly children?: ReactNode;
  /** Buttons, such as one that tries again. */
  readonly actions?: ReactNode;
}

/** The one part that shows a failure, so that no screen has to think of the code. */
export function Problem({ failure, title, children, actions }: ProblemProps): ReactElement {
  const { sentence, help, code } = explain(failure);
  const first = title ?? sentence;
  return (
    <Note
      kind="error"
      title={code === undefined ? first : <WithCode sentence={first} code={code} />}
      actions={actions}
    >
      {children === undefined ? null : <p>{children}</p>}
      <p>{title !== undefined && code === undefined ? `${sentence}. ${help}` : help}</p>
    </Note>
  );
}
