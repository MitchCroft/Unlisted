import {
  fingerprintOf,
  type KeptLetter,
  type TextHash,
  type WaitingLetter,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import type { KnownPlaces } from '../people/known-places.js';

export interface WaitingLetterParts {
  readonly places: Pick<KnownPlaces, 'lawNameOf'>;
  readonly hash: TextHash;
}

/** A letter that waits, as every page shows it. */
export function waitingLetterAnswer(
  { hash, places }: WaitingLetterParts,
  letter: WaitingLetter,
  /** Of its request. */
  law: string | undefined,
  /** What went for its request, oldest first. */
  sent: readonly (KeptLetter | 'unreadable')[],
): WaitingLetterAnswer {
  const { ref, followUp, kind, brokerName: company, to, subject, text, byHandOnly } = letter;
  const before = sent.findLast(
    (one) => one !== 'unreadable' && one.text === text && (one.to ?? to) === to,
  );
  return {
    ref,
    ...(followUp === undefined ? {} : { followUp }),
    company,
    kind,
    to,
    subject,
    text,
    byHandOnly,
    law: law === undefined ? undefined : places.lawNameOf(law),
    fingerprint: fingerprintOf(letter, hash),
    wentAlready:
      before === undefined || before === 'unreadable'
        ? undefined
        : { at: before.sentAt?.toISOString() },
  };
}
