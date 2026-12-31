import { useRef, type ReactElement, type ReactNode } from 'react';
import { Button, Loading, Problem } from '../ui/index.js';
import { texts } from './texts.js';
import type { Loaded } from './use-server.js';

/** Waits, says what went wrong with a button that tries again, or shows what came. */
export function WhenLoaded<Answer>(props: {
  readonly from: Loaded<Answer>;
  /** Ends the sentence "Loading ...". */
  readonly what: string;
  readonly children: (answer: Answer) => ReactNode;
}): ReactElement {
  const { from, what, children } = props;
  const place = useRef<HTMLDivElement>(null);
  if (from.state === 'there') return <>{children(from.answer)}</>;
  const tryAgain = () => {
    if (from.state !== 'failed') return;
    // The button goes away, and the keys have to go on from here.
    place.current?.focus();
    void from.again();
  };
  return (
    <div ref={place} tabIndex={-1}>
      {from.state === 'loading' ? (
        <Loading what={what} />
      ) : (
        <Problem
          failure={from.failure}
          title={texts.couldNotLoad(what)}
          actions={<Button onClick={tryAgain}>{texts.tryAgain}</Button>}
        />
      )}
    </div>
  );
}
