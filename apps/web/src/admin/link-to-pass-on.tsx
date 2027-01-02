import { useEffect, useId, useRef, type ReactElement } from 'react';
import type { NewLinkAnswer } from '@unlisted/core';
import { useNow } from '../time/use-now.js';
import { Note, PlainList, ToCopy } from '../ui/index.js';
import { texts } from './link-to-pass-on-texts.js';

/**
 * A link that was just made, which nobody can look up again. Give it the id of the link as its key. It comes
 * after a press, so the focus goes to it.
 */
export function LinkToPassOn(props: {
  readonly made: NewLinkAnswer;
  /** Whom it is for. */
  readonly whom: string;
  /** What only this kind of link does. */
  readonly points: readonly string[];
}): ReactElement {
  const { made, whom, points } = props;
  const now = useNow();
  const id = useId();
  const place = useRef<HTMLElement>(null);
  useEffect(() => {
    place.current?.focus();
  }, []);
  return (
    <section ref={place} tabIndex={-1} aria-labelledby={id} className="ui-card ui-card-outlined">
      <h2 id={id}>{texts.linkFor(whom)}</h2>
      <ToCopy pieces={[{ name: texts.link, text: made.link }]} />
      <Note title={texts.now}>{texts.nowText}</Note>
      <PlainList points={[texts.passOn, texts.worksUntil(made.endsAt, now), ...points]} />
    </section>
  );
}
