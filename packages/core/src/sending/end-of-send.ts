import type { LetterId, SendResult, WaitingLetter } from '../ports/upstream.js';
import { letterName, type LetterState, type SendEnded, type StoredSending } from './sending.js';

/** What came of one letter. */
export interface LetterOutcome extends LetterId {
  readonly state: LetterState;
}

/** What `SendingRepository.end` saves in one step. */
export interface SendingEnd extends SendEnded {
  readonly tries: number;
  /** The one more letter of the day was tried. Then the day has no other one. */
  readonly isOneMore: boolean;
  /** Letters that are not here wait, as if nothing had happened. */
  readonly outcomes: readonly LetterOutcome[];
}

/** Upstream sends so many first letters in one call, once the mail server took one. */
const LETTERS_IN_ONE_CALL = 10;

/**
 * How often the mail server can get a letter, for `begin`. If the app is cut off, this is what counts for
 * the day. `limit` is the one that `sendQueued` gets.
 */
export function mostTries(
  letters: readonly Pick<WaitingLetter, 'followUp' | 'byHandOnly'>[],
  limit: number,
): number {
  const sent = letters.filter(({ byHandOnly }) => !byHandOnly);
  const first = sent.filter(({ followUp }) => followUp === undefined).length;
  return sent.length - first + Math.min(first, limit);
}

/**
 * What to save about a send that has given a result. A letter of which nobody knows whether it went is
 * `open`: the one that upstream was at, if that is known and it was to go, and otherwise each that is not
 * told of.
 *
 * `setAside` are those that upstream has left out before.
 */
export function endOf(
  sending: Pick<StoredSending, 'letters' | 'tries' | 'isOneMore'>,
  result: SendResult,
  { at, setAside }: { readonly at: Date; readonly setAside: readonly LetterId[] },
): SendingEnd {
  const { bounced, doubtfulBounces, mayHaveGone, refused, sent, stopped, stoppedAt } = result;
  const states = new Map<string, LetterState>();
  const note = (letters: readonly LetterId[], state: LetterState): void => {
    for (const letter of letters) states.set(letterName(letter), state);
  };
  // What is noted later is known better.
  note(result.refusedWhenAsked ?? [], 'refused-when-asked');
  note(refused, 'refused');
  note(bounced, 'not-delivered');
  note(doubtfulBounces, 'doubtful');
  const toSend = sending.letters.filter(({ part }) => part === 'send');
  const isNamed =
    mayHaveGone === 'one' &&
    stoppedAt !== undefined &&
    toSend.some((each) => letterName(each) === letterName(stoppedAt));
  if (mayHaveGone !== 'none' && !isNamed) {
    // `bounced` names all that waited for a request. Where that was one letter, it is the refused one.
    const refs = sending.letters.map(({ ref }) => ref);
    const isAlone = ({ ref }: LetterId): boolean => refs.indexOf(ref) === refs.lastIndexOf(ref);
    const told = new Set(bounced.filter(isAlone).map(letterName));
    note(
      toSend.filter((each) => !told.has(letterName(each))),
      'open',
    );
  }
  if (isNamed) note([stoppedAt], 'open');
  note(sent, 'went');
  note(setAside, 'set-aside');
  const outcomes = sending.letters.flatMap((letter): LetterOutcome[] => {
    const state = states.get(letterName(letter));
    return state === undefined ? [] : [{ ...idOf(letter), state }];
  });
  return {
    at,
    mayHaveGone,
    ...(stopped === undefined ? {} : { stopped }),
    ...(stoppedAt === undefined ? {} : { stoppedAt }),
    tries: triesOf(result, sending.tries),
    isOneMore:
      sending.isOneMore &&
      outcomes.some(({ followUp, state }) => followUp === undefined && state !== 'set-aside'),
    outcomes,
  };
}

/** Rather too many than too few: a refused letter is tried again in later calls, and nobody counts it. */
function triesOf(result: SendResult, atMost: number): number {
  const { bounced, mayHaveGone, refused, refusedWhenAsked = [], sent } = result;
  const calls = 1 + Math.ceil(sent.length / LETTERS_IN_ONE_CALL) + bounced.length + refused.length;
  const known = sent.length + bounced.length + refused.length * calls + refusedWhenAsked.length;
  if (mayHaveGone === 'any') return Math.max(known, atMost);
  return known + (mayHaveGone === 'one' ? 1 : 0);
}

export const idOf = ({ ref, followUp }: LetterId): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});
