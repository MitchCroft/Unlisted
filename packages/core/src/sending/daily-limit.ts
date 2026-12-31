import type { WaitingLetter } from '../ports/upstream.js';

/** Mailbox providers stop people who suddenly send a lot. The operator can choose another number. */
export const LETTERS_A_DAY = 50;

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** How often the mail server was given a letter in one send. */
export interface Tries {
  readonly beganAt: Date;
  /** Undefined while it is at work, or when it was cut off. */
  readonly endedAt: Date | undefined;
  readonly count: number;
  /** It took one first letter along above the limit (`MayGoToday.isOneMore`). */
  readonly isOneMore: boolean;
}

export interface TodayNeeds {
  readonly now: Date;
  /** An IANA name such as `Europe/London`, from the configuration. Fails when there is no such zone. */
  readonly timeZone: string;
  readonly limit: number;
  /** From `SendingRepository.listTries`, since `triesSince(now)`. */
  readonly tries: readonly Tries[];
  /** What is approved to go now, or what waits. */
  readonly letters: readonly Pick<WaitingLetter, 'followUp' | 'byHandOnly'>[];
}

/** What is left of a day, whatever is to go. */
export interface LeftToday {
  readonly left: number;
  /** The one first letter that a day has above the limit (`MayGoToday.isOneMore`) was used. */
  readonly isOneMoreUsed: boolean;
}

export interface Today extends LeftToday, MayGoToday {
  readonly limit: number;
  /** How many were tried today, also those that the mail server refused. */
  readonly tried: number;
}

export interface MayGoToday {
  /** How many first letters may go now. */
  readonly firstLetters: number;
  /** First letters that wait for another day, and for another approval. */
  readonly heldBack: number;
  /**
   * One first letter goes above the limit. Upstream cannot send answers and reminders alone while a first
   * letter waits, and they can be about a deadline. The owner allowed one such letter in a day (#178).
   */
  readonly isOneMore: boolean;
  /**
   * Answers and reminders that wait for another day, and for another approval: the one more letter of
   * today was used, and upstream cannot send them alone. Tell the person. They go today if no first
   * letter waits any more, for example because the person sets those aside.
   */
  readonly followUpsHeldBack: number;
}

/** Everything that can count for today, wherever the day begins. */
export const triesSince = (now: Date): Date => new Date(now.getTime() - 2 * DAY_IN_MS);

/**
 * What may still go today. First letters are held back. Answers and reminders use up the limit too, like
 * every letter that was refused, but they only wait when they could not go without a second first letter
 * above the limit.
 */
export function lettersToday({ now, timeZone, limit, tries, letters }: TodayNeeds): Today {
  const dayOf = dayIn(timeZone);
  const today = dayOf(now);
  // Over midnight, a send counts for both days, because nobody noted when each letter went. One from
  // after now is there when the clock was set back, and then counts as well.
  const ofToday = tries.filter(
    ({ beganAt, endedAt = beganAt }) => endedAt > now || dayOf(endedAt) === today,
  );
  const tried = ofToday.reduce((sum, { count }) => sum + count, 0);
  const left = Math.max(0, limit - tried);
  const isOneMoreUsed = ofToday.some((each) => each.isOneMore);
  return { limit, tried, left, isOneMoreUsed, ...mayGoToday({ left, isOneMoreUsed }, letters) };
}

/**
 * Which of these may go with what is left of the day. The page works it out again each time that somebody
 * sets a letter aside.
 */
export function mayGoToday(
  { left, isOneMoreUsed }: LeftToday,
  letters: TodayNeeds['letters'],
): MayGoToday {
  const sent = letters.filter(({ byHandOnly }) => !byHandOnly);
  const first = sent.filter(({ followUp }) => followUp === undefined).length;
  const followUps = sent.length - first;
  const room = Math.min(first, Math.max(0, left - followUps));
  const needsOneMore = room === 0 && first > 0 && followUps > 0;
  const isOneMore = needsOneMore && !isOneMoreUsed;
  const firstLetters = isOneMore ? 1 : room;
  return {
    firstLetters,
    isOneMore,
    heldBack: first - firstLetters,
    followUpsHeldBack: needsOneMore && !isOneMore ? followUps : 0,
  };
}

function dayIn(timeZone: string): (time: Date) => string {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (time) => format.format(time);
}
