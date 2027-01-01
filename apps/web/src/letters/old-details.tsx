import type { ReactElement } from 'react';
import type { OldDetails } from '@unlisted/core';
import { Note } from '../ui/index.js';
import { oldDetailsTexts } from './old-details-texts.js';

/** What somebody can do about a text with old details. */
export type OldDetailsAdvice = keyof typeof oldDetailsTexts.advice;

/** Beside a text that waits: that it has details of the person that are different by now, or may have. */
export function OldDetailsNote(props: {
  /** Nothing is said when the text has the details of now. */
  readonly oldDetails: OldDetails | undefined;
  /** From `useIsOwn`. */
  readonly isOwn: boolean;
  /** Left out where nothing can be done. */
  readonly advice?: OldDetailsAdvice | undefined;
}): ReactElement | null {
  const { oldDetails, isOwn, advice } = props;
  if (oldDetails === undefined) return null;
  const { changed, isCertain } = oldDetails;
  const texts = isOwn ? oldDetailsTexts.you : oldDetailsTexts.them;
  return (
    <Note kind="warning" title={isCertain ? texts.title : texts.unsureTitle}>
      {changed.length === 0 ? null : <p>{texts.changed(changed)}</p>}
      {isCertain ? null : <p>{texts.unsure}</p>}
      {advice === undefined ? null : <p>{oldDetailsTexts.advice[advice]}</p>}
    </Note>
  );
}
