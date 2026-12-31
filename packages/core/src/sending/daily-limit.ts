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

export interface Today {
  readonly limit: number;
  /** How many were tried today, also those that the mail server refused. */
  readonly tried: number;
  readonly left: number;
  /** How many first letters may go now. */
  readonly firstLetters: number;
  /** First letters that wait for another day, and for another approval. */
  readonly heldBack: number;
  /**
   * One first letter goes above the limit. Upstream cannot send answers and reminders alone while a first
   * letter waits, and those are never held back.
   */
  readonly isOneMore: boolean;
}

/** Everything that can count for today, wherever the day begins. */
export const triesSince = (now: Date): Date => new Date(now.getTime() - 2 * DAY_IN_MS);

/**
 * What may still go today. Only first letters are held back: an answer or a reminder can be about a
 * deadline. They use up the limit like the others, and so does every letter that was refused.
 */
export function lettersToday({ now, timeZone, limit, tries, letters }: TodayNeeds): Today {
  const dayOf = dayIn(timeZone);
  const today = dayOf(now);
  // Over midnight, a send counts for both days, because nobody noted when each letter went. One from
  // after now is there when the clock was set back, and then counts as well.
  const tried = tries
    .filter(({ beganAt, endedAt = beganAt }) => endedAt > now || dayOf(endedAt) === today)
    .reduce((sum, { count }) => sum + count, 0);
  const left = Math.max(0, limit - tried);
  const sent = letters.filter(({ byHandOnly }) => !byHandOnly);
  const first = sent.filter(({ followUp }) => followUp === undefined).length;
  const followUps = sent.length - first;
  const room = Math.min(first, Math.max(0, left - followUps));
  const isOneMore = room === 0 && first > 0 && followUps > 0;
  const firstLetters = isOneMore ? 1 : room;
  return { limit, tried, left, firstLetters, heldBack: first - firstLetters, isOneMore };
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
