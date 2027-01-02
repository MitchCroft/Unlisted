import { sendingWorld } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { LetterId, SendResult } from '../ports/upstream.js';
import { changesByAnswer, cutOff } from './changes.js';
import { endOf, idOf, mostTries } from './end-of-send.js';
import { mostThatWent } from './most-that-went.js';
import { letterName, type LetterState, type Said, type SendingLetter } from './sending.js';

const { NOW, letter } = sendingWorld;

const first = (number: number, more: Partial<SendingLetter> = {}): SendingLetter => ({
  ...idOf(letter(number)),
  kind: 'first-letter',
  brokerName: `Company ${String(number)}`,
  ...{ part: 'send', fingerprint: 'f', state: 'open' },
  ...more,
});
const reminder = (number: number, more: Partial<SendingLetter> = {}): SendingLetter =>
  first(number, { kind: 'reminder', followUp: 'reminder', ...more });
const many = (
  count: number,
  from: number,
  more: Partial<SendingLetter> = {},
): readonly SendingLetter[] =>
  Array.from({ length: count }, (_, index) => first(from + index, more));

const WENT = { state: 'went' } as const;
/** The app was stopped in the middle, and `tries` is what it saved before the first letter. */
const stopped = (
  letters: readonly SendingLetter[],
  tries: number,
  more: Partial<Parameters<typeof mostThatWent>[0]> = {},
  of?: Parameters<typeof mostThatWent>[1],
): number | undefined =>
  mostThatWent({ letters, tries, beganAt: NOW, ended: cutOff(NOW, true), ...more }, of);

describe('[review-approve] how many letters can have gone at most', () => {
  it('is what was left of the day when the app was stopped', () => {
    // Four may go that day, three are noted, and nobody knows about 35.
    expect(stopped([...many(3, 1, WENT), ...many(35, 4)], 4)).toBe(1);
    // None is noted, such as when the folder cannot be read.
    expect(stopped(many(38, 1), 4)).toBe(4);
    // The day has room for all of them.
    expect(stopped(many(38, 1), 38)).toBe(38);
    // All that could go are noted.
    expect(stopped([...many(4, 1, WENT), ...many(34, 5)], 4)).toBe(0);
    // Its job is over, and nobody has saved how it ended.
    expect(stopped([...many(3, 1, WENT), ...many(35, 4)], 4, { ended: undefined })).toBe(1);
  });

  it('counts every answer and reminder, because the limit of the day holds none back', () => {
    const letters = [reminder(1), reminder(2, WENT), reminder(3), ...many(5, 4)];
    // Three reminders, and one first letter.
    expect(stopped(letters, 4)).toBe(3);
    expect(stopped([...letters, first(9, WENT)], 4)).toBe(2);
    expect(stopped([reminder(1), reminder(2)], 2)).toBe(2);
  });

  it('takes nothing away for what somebody only said, because they can be wrong', () => {
    for (const said of ['went', 'count-as-sent', 'close-anyway'] as const) {
      expect(stopped([first(1, { ...WENT, said }), ...many(5, 2)], 2)).toBe(2);
    }
    expect(stopped([first(1, { state: 'to-mark', said: 'went' }), ...many(5, 2)], 2)).toBe(2);
    expect(stopped([first(1, { state: 'waits', said: 'did-not-go' }), ...many(5, 2)], 2)).toBe(2);
    const unsure = first(1, { state: 'cannot-tell', said: 'cannot-tell' });
    expect(stopped([unsure, ...many(5, 2)], 2)).toBe(2);
    // The removal tool has noted it since, so that one is known.
    expect(stopped([{ ...unsure, ...WENT }, ...many(5, 2)], 2)).toBe(1);
  });

  it('takes nothing away for one that was refused or came back', () => {
    for (const state of ['not-delivered', 'doubtful', 'refused'] as const) {
      expect(stopped([first(1, { state }), ...many(5, 2)], 2)).toBe(2);
    }
  });

  it('is one when the send has told of all others', () => {
    const ended = { at: NOW, mayHaveGone: 'one', stopped: 'server-unreachable' } as const;
    // After its end, `tries` is how many it gave to the mail server.
    expect(stopped([first(1, WENT), ...many(5, 2)], 2, { ended })).toBe(1);
    expect(stopped(many(5, 1), 1, { ended })).toBe(1);
  });

  it('is nothing when no letter is open', () => {
    expect(stopped([first(1, WENT), first(2, { state: 'cannot-tell' })], 2)).toBe(0);
  });

  it('is the same for those of which somebody cannot tell, and for these alone', () => {
    const unsure = { state: 'cannot-tell', said: 'cannot-tell' } as const;
    const most = (letters: readonly SendingLetter[], tries: number, more = {}) =>
      stopped(letters, tries, more, 'cannot-tell');
    // Four could go that day, three are noted.
    expect(most([...many(3, 1, WENT), ...many(37, 4, unsure)], 4)).toBe(1);
    expect(most(many(40, 1, unsure), 3)).toBe(3);
    expect(most(many(4, 1, unsure), 40)).toBe(4);
    expect(most([reminder(1, unsure), reminder(2, unsure), ...many(5, 3, unsure)], 4)).toBe(4);
    // What somebody said of the others takes nothing away, and those are not among them.
    const went = { state: 'to-mark', said: 'went' } as const;
    expect(most([...many(3, 1, went), ...many(2, 4), ...many(5, 6, unsure)], 3)).toBe(3);
    expect(most([...many(3, 1), first(4, unsure)], 3)).toBe(1);
    expect(stopped([...many(3, 1), first(4, unsure)], 3)).toBe(3);
    expect(most(many(3, 1), 3)).toBe(0);
    const ended = { at: NOW, mayHaveGone: 'one', stopped: 'server-unreachable' } as const;
    expect(most(many(2, 1, unsure), 5, { ended })).toBe(1);
    // Nobody can tell.
    expect(most([...many(3, 1, WENT), ...many(3, 4, unsure)], 2)).toBeUndefined();
    expect(most(many(3, 1, unsure), 3, { beganAt: undefined })).toBeUndefined();
  });

  it('counts a letter whose state cannot be read as open', () => {
    expect(stopped([first(1, { state: 'odd' as LetterState }), ...many(2, 2)], 3)).toBe(3);
  });

  it.each([
    ['the send never began', many(3, 1), 3, { beganAt: undefined }],
    ['it ended, and nothing was in doubt', many(3, 1), 3, { ended: cutOff(NOW, false) }],
    ['an open letter was not to go', [first(1, { part: 'by-hand' }), first(2)], 2, {}],
    ['more are noted than could go', [...many(3, 1, WENT), ...many(3, 4)], 2, {}],
    ['fewer could go than there are reminders', [reminder(1), reminder(2), first(3)], 1, {}],
    ['the number is damaged', many(3, 1), NaN, {}],
  ] as const)('is not known when %s', (_what, letters, tries, more) => {
    expect(stopped(letters, tries, more)).toBeUndefined();
  });

  /**
   * Sends of every kind, stopped at any step, with a removal tool that does as upstream does, and with answers
   * that are not true. The number is never smaller than how many of the open letters really went.
   */
  it('is never too small, wherever a send was stopped and whatever somebody said', () => {
    const random = numbers(551);
    const seen = { exact: 0, more: 0, loses: 0, unsure: 0 };
    for (let round = 0; round < 4000; round += 1) {
      const it = stoppedSomewhere(random);
      const most = mostThatWent(it);
      const went = it.letters.filter(
        (each) => each.state === 'open' && it.gone.has(letterName(each)),
      );
      expect(most, JSON.stringify({ round, ...it })).toBeGreaterThanOrEqual(went.length);
      const unsure = it.letters.filter(
        (each) => each.state === 'cannot-tell' && it.gone.has(letterName(each)),
      );
      expect(mostThatWent(it, 'cannot-tell'), JSON.stringify(it)).toBeGreaterThanOrEqual(
        unsure.length,
      );
      if (unsure.length > 0) seen.unsure += 1;
      if (most === went.length) seen.exact += 1;
      else seen.more += 1;
      if (it.isOneLost) seen.loses += 1;
    }
    // All of these really came up.
    const { unsure, ...others } = seen;
    for (const times of Object.values(others)) expect(times).toBeGreaterThan(500);
    // Somebody said "I cannot tell" of one that had gone.
    expect(unsure).toBeGreaterThan(300);
  });
});

/** From 0 up to, and without, `below`. The same ones in each run. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

/** What the app has stored about a send that was stopped, and what really went. */
function stoppedSomewhere(random: (below: number) => number) {
  const toSend = [
    ...Array.from({ length: random(4) }, (_, index) => reminder(index + 1)),
    // Some have a reminder as well.
    ...many(1 + random(7), 1 + random(4)),
  ];
  const others = [
    first(20, { part: 'by-hand', state: 'waits' }),
    first(21, { part: 'set-aside', state: 'set-aside' }),
  ];
  const limit = 1 + random(8);
  const isFirst = ({ followUp }: LetterId): boolean => followUp === undefined;
  const begun = mostTries(
    toSend.map((each) => ({ ...each, byHandOnly: false })),
    limit,
  );

  // The removal tool: answers and reminders first, and then first letters up to the limit.
  const going = [
    ...toSend.filter((each) => !isFirst(each)),
    ...toSend.filter(isFirst).slice(0, limit),
  ];
  const [gone, noted, bounced] = [new Set<string>(), new Set<string>(), new Set<string>()];
  const stopsAt = random(going.length + 1);
  let isOneLost = false;
  for (const [index, each] of going.entries()) {
    if (bounced.has(each.ref)) continue;
    if (index === stopsAt) {
      // Right before the letter, or after the mail server has it and before that is noted.
      isOneLost = random(2) === 1;
      if (isOneLost) gone.add(letterName(each));
      break;
    }
    const fate = random(10);
    if (fate === 0) bounced.add(each.ref);
    if (fate <= 1) continue;
    gone.add(letterName(each));
    noted.add(letterName(each));
  }

  const known = (names: ReadonlySet<string>): readonly LetterId[] =>
    toSend.filter((each) => names.has(letterName(each))).map(idOf);
  const nothing: SendResult = {
    ...{ sent: [], bounced: [], doubtfulBounces: [], refused: [], heldForConsent: 0 },
    mayHaveGone: 'any',
  };
  const ways = [
    // It was killed, and the folder cannot be read, or nobody has looked at it.
    () => ({
      letters: toSend,
      ended: random(2) === 0 ? undefined : cutOff(NOW, true),
      tries: begun,
    }),
    // It was killed, and what the removal tool has noted is known.
    () => ({
      letters: toSend.map((each) => (noted.has(letterName(each)) ? { ...each, ...WENT } : each)),
      ...{ ended: cutOff(NOW, true), tries: begun },
    }),
    // The app went on, and the removal tool gave a result.
    () => {
      const mayHaveGone = random(2) === 0 ? ('one' as const) : ('any' as const);
      const sent = mayHaveGone === 'one' || random(2) === 0 ? known(noted) : [];
      const before = { letters: toSend, tries: begun, isOneMore: false };
      const end = endOf(before, { ...nothing, sent, mayHaveGone }, { at: NOW, setAside: [] });
      const states = new Map(end.outcomes.map((each) => [letterName(each), each.state]));
      const letters = toSend.map((each) => ({
        ...each,
        state: states.get(letterName(each)) ?? ('waits' as const),
      }));
      return { letters, ended: end, tries: end.tries };
    },
  ];
  const { letters, ...how } = (ways[random(ways.length)] ?? fail)();

  const answered = letters.map((each): SendingLetter => {
    const said = (['went', 'did-not-go', 'cannot-tell'] as const)[random(9)];
    const [change] = said === undefined ? [] : (changesByAnswer([each], [each], said) ?? []);
    if (change === undefined || said === undefined) return each;
    // The removal tool may have been told of it since.
    const isTold = change.state === 'to-mark' && random(2) === 0;
    return { ...each, said: said satisfies Said, state: isTold ? 'went' : change.state };
  });
  return { ...how, letters: [...answered, ...others], beganAt: NOW, gone, isOneLost };
}

function fail(): never {
  throw new Error('There is no such way');
}
