import { sendingWorld } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { SendResult } from '../ports/upstream.js';
import { endOf, mostTries } from './end-of-send.js';
import type { ApprovedLetter, LetterPart, LetterState, SendingLetter } from './sending.js';

const { BY_HAND, FIRST, NOW, REMINDER, SECOND, letter } = sendingWorld;

const THIRD = letter(5);
const LEFT_OUT = letter(6);
/** A second letter for the request of the first. */
const ANSWER = letter(1, { followUp: 'answer-wants_id', kind: 'answer' });

const partOf = (each: typeof FIRST): LetterPart =>
  each.byHandOnly ? 'by-hand' : each === LEFT_OUT ? 'set-aside' : 'send';
const letters = [ANSWER, REMINDER, FIRST, SECOND, THIRD, BY_HAND, LEFT_OUT].map(
  (each): SendingLetter => ({
    ref: each.ref,
    ...(each.followUp === undefined ? {} : { followUp: each.followUp }),
    kind: each.kind,
    brokerName: each.brokerName,
    part: partOf(each),
    fingerprint: 'f',
    state: partOf(each) === 'send' ? 'open' : 'waits',
  }),
);

const id = ({ ref, followUp }: typeof FIRST): Pick<ApprovedLetter, 'ref' | 'followUp'> => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});
const nothing: SendResult = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
  mayHaveGone: 'none',
};
const end = (result: Partial<SendResult>): ReturnType<typeof endOf> =>
  endOf(
    { letters, tries: 5, isOneMore: true },
    { ...nothing, ...result },
    { at: NOW, setAside: [id(LEFT_OUT)] },
  );
const states = (result: Partial<SendResult>): (readonly [string, LetterState])[] =>
  end(result).outcomes.map(({ ref, followUp, state }) => [
    [ref.at(-1), followUp?.split('-')[0]].filter(Boolean).join('-'),
    state,
  ]);

describe('[review-approve] what came of a send', () => {
  it('names what went, what was refused and what is set aside, and leaves the others waiting', () => {
    const result = {
      sent: [REMINDER, FIRST].map(id),
      bounced: [id(SECOND)],
      refused: [id(ANSWER)],
      stopped: 'sending-limit' as const,
      stoppedAt: id(THIRD),
    };
    expect(end(result)).toMatchObject({
      at: NOW,
      mayHaveGone: 'none',
      stopped: 'sending-limit',
      stoppedAt: id(THIRD),
    });
    expect(states(result)).toEqual([
      ['1-answer', 'refused'],
      ['3-reminder', 'went'],
      ['1', 'went'],
      ['2', 'not-delivered'],
      ['6', 'set-aside'],
    ]);
  });

  it('tells a doubtful refusal from a missing address, and one from before anything went', () => {
    expect(
      states({ bounced: [SECOND, THIRD].map(id), doubtfulBounces: [id(THIRD)] }).slice(0, 2),
    ).toEqual([
      ['2', 'not-delivered'],
      ['5', 'doubtful'],
    ]);
    expect(states({ refusedWhenAsked: [id(SECOND)], stopped: 'addresses-refused' })[0]).toEqual([
      '2',
      'refused-when-asked',
    ]);
  });

  it('leaves only the letter open that it was at, when that is known', () => {
    const cut = { mayHaveGone: 'one', stoppedAt: id(SECOND), stopped: 'interrupted' } as const;
    expect(states({ ...cut, sent: [id(FIRST)], refused: [SECOND, ANSWER].map(id) })).toEqual([
      ['1-answer', 'refused'],
      ['1', 'went'],
      ['2', 'open'],
      ['6', 'set-aside'],
    ]);
  });

  it.each([{ mayHaveGone: 'one' }, { mayHaveGone: 'any', stoppedAt: id(SECOND) }] as const)(
    'leaves every letter open that it does not tell of, with %o',
    (cut) => {
      expect(
        states({ ...cut, sent: [id(REMINDER)], refused: [id(SECOND)], bounced: [id(THIRD)] }),
      ).toEqual([
        ['1-answer', 'open'],
        ['3-reminder', 'went'],
        ['1', 'open'],
        ['2', 'open'],
        ['5', 'not-delivered'],
        ['6', 'set-aside'],
      ]);
      // Both letters of the request are named, and nobody can tell which one was refused.
      expect(states({ ...cut, bounced: [ANSWER, FIRST].map(id) }).slice(0, 3)).toEqual([
        ['1-answer', 'open'],
        ['3-reminder', 'open'],
        ['1', 'open'],
      ]);
    },
  );

  it.each([
    ['is not in the approval', id(letter(8))],
    ['is another letter of an approved request', { ref: FIRST.ref, followUp: 'reminder' }],
    ['was only for sending by hand', id(BY_HAND)],
    ['was set aside', id(LEFT_OUT)],
  ])('leaves every letter open when the one that it was at %s', (_name, stoppedAt) => {
    const cut = { mayHaveGone: 'one', stoppedAt, stopped: 'interrupted' } as const;
    expect(states({ ...cut, sent: [id(FIRST)] })).toEqual([
      ['1-answer', 'open'],
      ['3-reminder', 'open'],
      ['1', 'went'],
      ['2', 'open'],
      ['5', 'open'],
      ['6', 'set-aside'],
    ]);
  });

  it('uses up the one more letter of the day only when a first letter was tried', () => {
    expect(end({ sent: [id(FIRST)] }).isOneMore).toBe(true);
    for (const more of [
      { refused: [id(FIRST)] },
      { bounced: [id(FIRST)] },
      { refusedWhenAsked: [id(FIRST)] },
      { mayHaveGone: 'one', stoppedAt: id(FIRST) },
      { mayHaveGone: 'any' },
    ] as const) {
      expect(end(more).isOneMore).toBe(true);
    }
    expect(end({ stopped: 'wrong-password' }).isOneMore).toBe(false);
    expect(end({ sent: [id(REMINDER)], refused: [id(ANSWER)] }).isOneMore).toBe(false);
    const before = { letters, tries: 5, isOneMore: false };
    const result = { ...nothing, sent: [id(FIRST)] };
    expect(endOf(before, result, { at: NOW, setAside: [] }).isOneMore).toBe(false);
  });

  it('counts every try for the day, rather too many than too few', () => {
    expect(end({ sent: [FIRST, SECOND].map(id) }).tries).toBe(2);
    expect(end({ sent: [id(FIRST)], bounced: [id(SECOND)] }).tries).toBe(2);
    // A refused one can be tried again in each of the calls that follow.
    expect(end({ sent: [id(FIRST)], refused: [id(ANSWER)] }).tries).toBeGreaterThanOrEqual(3);
    expect(end({ refusedWhenAsked: [id(FIRST)] }).tries).toBe(1);
    expect(end({ mayHaveGone: 'one', stoppedAt: id(FIRST) }).tries).toBe(1);
    expect(end({ mayHaveGone: 'any' }).tries).toBe(5);
  });

  it('counts at the most what the limit lets go, until there is a result', () => {
    expect(mostTries([ANSWER, REMINDER, FIRST, SECOND, THIRD, BY_HAND], 2)).toBe(4);
    expect(mostTries([ANSWER, FIRST], 10)).toBe(2);
  });
});
