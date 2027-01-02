import {
  fingerprintOf,
  goneBefore,
  hasOldNameInSubject,
  isAbout,
  isNotClear,
  oldDetailsOf,
  textOfLetter,
  wentBeforeAt,
  type CountedAsSent,
  type KeptLetter,
  type KnownRequest,
  type ReplySummary,
  type RequestRef,
  type TextHash,
  type UndoneDecision,
  type WaitingLetter,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import type { KnownPlaces } from '../people/known-places.js';

export interface WaitingLetterParts {
  readonly places: Pick<KnownPlaces, 'lawNameOf'>;
  readonly hash: TextHash;
}

/**
 * When the newest answer came whose meaning is not clear, by request. Give it the oldest first. Once somebody has
 * said what one means, nobody has to look at it again before a letter goes.
 */
export const unclearAnswers = (
  replies: readonly Pick<ReplySummary, 'kind' | 'receivedAt' | 'ref' | 'said'>[],
): ReadonlyMap<RequestRef, Date> =>
  new Map(
    replies
      .filter((reply) => isNotClear(reply) && !isSaid(reply))
      .map(({ receivedAt, ref }) => [ref, receivedAt]),
  );
const isSaid = ({ said }: Pick<ReplySummary, 'said'>): boolean =>
  typeof said === 'object' && said.meaning !== 'not-sure';

/** A letter that waits, as every page shows it. */
export function waitingLetterAnswer(
  { hash, places }: WaitingLetterParts,
  letter: WaitingLetter,
  /** Undefined when it is not known. */
  request: Pick<KnownRequest, 'ref' | 'law' | 'sentAt' | 'details' | 'notCovered'> | undefined,
  /** What went for its request, oldest first. */
  sent: readonly (KeptLetter | 'unreadable')[],
  /** From `SendingRepository.listUndone`. */
  undone: readonly UndoneDecision[],
  /** From `unclearAnswers`. Only a reminder says something about it. */
  unclear: ReadonlyMap<RequestRef, Date>,
  /** The removal tool does not have the details of now, or nobody knows whether it has. */
  isBehind: boolean,
  counted: CountedAsSent,
): WaitingLetterAnswer {
  const { ref, followUp, kind, brokerName: company, to, subject, text, byHandOnly } = letter;
  const law = request?.law;
  const wentAt = request && wentBeforeAt(letter, [request]);
  const oldDetails = oldDetailsOf(request, textOfLetter(letter), isBehind);
  const before = sent.findLast(
    (one) => one !== 'unreadable' && goneBefore([letter], [one]).length > 0,
  );
  const its = undone.filter((each) => isAbout(each, letter)).map(({ action }) => action);
  const answeredAt = kind === 'reminder' ? unclear.get(ref) : undefined;
  // Of the two, this one needs an answer before the letter goes.
  const didNotWork = its.find((action) => action === 'mark-sent') ?? its[0];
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
        : {
            at: before.sentAt?.toISOString(),
            ...(counted.letters.has(before) ? { countedAsSent: true } : {}),
          },
    ...(wentAt === undefined
      ? {}
      : {
          goesAgain: {
            at: wentAt.toISOString(),
            ...(counted.requests.get(ref)?.isFirst === true ? { countedAsSent: true } : {}),
          },
        }),
    ...(oldDetails === undefined ? {} : { oldDetails }),
    ...(hasOldNameInSubject(request, textOfLetter(letter), isBehind)
      ? { subjectHasOldName: true }
      : {}),
    ...(didNotWork === undefined ? {} : { didNotWork }),
    ...(request?.notCovered === true ? { notCovered: true } : {}),
    ...(answeredAt && { answeredUnclearly: { at: answeredAt.toISOString() } }),
  };
}
