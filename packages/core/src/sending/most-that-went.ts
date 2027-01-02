import {
  inDoubt,
  type InDoubt,
  type Said,
  type SendingLetter,
  type StoredSending,
} from './sending.js';

/** After these, a letter counts as gone only because somebody said so. */
const SAID_THAT_IT_WENT: readonly Said[] = ['went', 'count-as-sent', 'close-anyway'];
const isFirst = ({ followUp }: Pick<SendingLetter, 'followUp'>): boolean => followUp === undefined;
/** The removal tool has noted it, whatever anybody said. */
const isKnownToHaveGone = ({ said, state }: Pick<SendingLetter, 'said' | 'state'>): boolean =>
  state === 'went' && !(said !== undefined && SAID_THAT_IT_WENT.includes(said));

/**
 * How many letters of which nobody has said anything can have gone at most, or how many of which somebody cannot
 * tell. Somebody who looks for them in their mailbox, or chooses what goes again, goes by this number, so it is never
 * too small. Undefined when nobody can tell.
 *
 * `begin` saved how many letters the mail server can get: every answer and reminder, and as many first letters
 * as may go that day. Each first letter that the removal tool has noted was one of those. What somebody only
 * said takes nothing away, because they can be wrong. Nor does a letter that was refused or came back.
 */
export function mostThatWent(
  {
    beganAt,
    ended,
    letters,
    tries,
  }: Pick<StoredSending, 'beganAt' | 'ended' | 'letters' | 'tries'>,
  of: Exclude<InDoubt, 'to-mark'> = 'open',
): number | undefined {
  const open = letters.filter(({ state }) => inDoubt(state) === of);
  if (open.length === 0) return 0;
  // None of these can be, so something in what is stored is wrong.
  const isOdd = beganAt === undefined || open.some(({ part }) => part !== 'send');
  if (isOdd || ended?.mayHaveGone === 'none') return undefined;
  // The result of the send has told of all others. What `tries` counts is something else then.
  if (ended?.mayHaveGone === 'one') return 1;
  const toSend = letters.filter(({ part }) => part === 'send');
  const first = toSend.filter(isFirst);
  const firstLeft = tries - (toSend.length - first.length) - first.filter(isKnownToHaveGone).length;
  // More went than this send could send, so these are not the numbers of this send alone.
  if (!(firstLeft >= 0)) return undefined;
  const openFirst = open.filter(isFirst).length;
  return open.length - openFirst + Math.min(openFirst, firstLeft);
}
