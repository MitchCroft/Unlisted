import type { ReactElement } from 'react';
import type { OldDetails, WaitingLetterAnswer } from '@unlisted/core';
import { Note } from '../ui/index.js';
import { oldDetailsTexts } from './old-details-texts.js';

/** What somebody can do about a text with old details. */
export type OldDetailsAdvice = keyof typeof oldDetailsTexts.advice;

/** What helps also while nobody knows whether the text will be written again. */
const CORRECTS: readonly OldDetailsAdvice[] = ['by-hand', 'form'];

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
  const { changed, isBehind, isCertain } = oldDetails;
  const texts = isOwn ? oldDetailsTexts.you : oldDetailsTexts.them;
  return (
    <Note kind="warning" title={isCertain ? texts.title : texts.unsureTitle}>
      {changed.length === 0 ? null : <p>{texts.changed(changed)}</p>}
      {isCertain ? null : <p>{isBehind === true ? texts.behind : texts.unsure}</p>}
      {advice === undefined || (isBehind === true && !CORRECTS.includes(advice)) ? null : (
        <p>{oldDetailsTexts.advice[advice]}</p>
      )}
    </Note>
  );
}

/**
 * Beside a follow-up whose subject has an earlier name, also when its text has the one of now. Nothing can be done
 * about it: with another subject, the company may not see that the letters belong together.
 */
export function OldSubject(props: {
  readonly letter: Pick<WaitingLetterAnswer, 'subjectHasOldName'> | undefined;
  /** From `useIsOwn`. */
  readonly isOwn: boolean;
}): ReactElement | null {
  const { letter, isOwn } = props;
  if (letter?.subjectHasOldName !== true) return null;
  return <Note>{(isOwn ? oldDetailsTexts.you : oldDetailsTexts.them).subject}</Note>;
}
