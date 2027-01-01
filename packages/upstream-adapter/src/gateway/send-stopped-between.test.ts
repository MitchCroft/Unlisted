import {
  UnreadablePersonError,
  type LetterId,
  type SendOptions,
  type SendResult,
  type WaitingLetter,
} from '@unlisted/core';
import { A_CONSENT, EVERY_BROKER, HELD, heldUntil, takeBack } from '@unlisted/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import { MailStop } from './failures.js';
import { MAILBOX } from './every-method.test-helper.js';
import { answers, failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';
import {
  PAUSE_MS,
  recordOf,
  sending,
  waitsBetweenLetters,
  writeFirstLetters,
  writeReminders,
  type Taken,
} from './send-scripted.test-helper.js';
import { SendWatch } from './send-watch.js';

// The app looks at the record while a call sends, and can end the call in the pause between two letters.
// Time only passes in those pauses here. contract-stopped-send-live-upstream.test.ts and
// mail-refused-live-upstream.test.ts show the same with the pinned release.

const NOTHING_WENT = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
} as const;

const idOf = ({ ref, followUp }: LetterId): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});
const stopsLogged = ({ logger }: ScriptedUpstream): unknown[] =>
  logger.entries
    .filter(({ message }) => message === 'Sending mail stopped')
    .map(({ fields }) => fields);
const sends = ({ calls }: ScriptedUpstream): number =>
  calls.filter(([tool]) => tool === 'fdb_send').length;

interface Reminded {
  readonly scripted: ScriptedUpstream;
  /** All that wait, and nothing else does except one first letter. */
  readonly letters: readonly WaitingLetter[];
  /** The letters that the mail server was asked to take, by their number from 1. */
  readonly tried: number[];
}

/** So many reminders wait. `server` says what becomes of the one with this number. */
async function reminders(
  count: number,
  server: (at: number, letter: WaitingLetter) => Taken = () => 'taken',
  during?: (passed: number, tried: readonly number[]) => void | Promise<void>,
): Promise<Reminded> {
  const tried: number[] = [];
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_status: answers({ by_state: {} }),
    fdb_send: async (args, self) => {
      const send = sending((letter) => {
        tried.push(tried.length + 1);
        return server(tried.length, letter);
      });
      const answer = await send(args, self);
      // It takes a moment to end, in which the app can look as well.
      if (!self.isInterrupted) await self.betweenLetters?.();
      return answer;
    },
  });
  await writeReminders(scripted, count);
  waitsBetweenLetters(scripted, (passed) => during?.(passed, tried));
  return { scripted, letters: (await recordOf(scripted)).waiting, tried };
}

async function send(
  scripted: ScriptedUpstream,
  more: Partial<SendOptions> = {},
  hold = HELD,
): Promise<SendResult> {
  const { waiting } = await recordOf(scripted);
  const options = {
    approved: waiting,
    acceptFirstLetterWarning: true,
    chosen: EVERY_BROKER,
    ...more,
  };
  return scripted.gateway.sendQueued(person, MAILBOX, options, hold);
}

const waitingNow = async (scripted: ScriptedUpstream): Promise<readonly LetterId[]> =>
  (await recordOf(scripted)).waiting.map(idOf);

describe('[failure-contract] a mail server that begins to refuse everyone while reminders go out', () => {
  it('costs two of 60 reminders after it took one', async () => {
    const { scripted, letters, tried } = await reminders(60, (at) =>
      at === 1 ? 'taken' : 'no such address',
    );
    const ids = letters.map(idOf);
    expect(await send(scripted)).toEqual({
      ...NOTHING_WENT,
      sent: ids.slice(0, 1),
      bounced: ids.slice(1, 3),
      doubtfulBounces: ids.slice(1, 3),
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
    expect(tried).toHaveLength(3);
    expect(sends(scripted)).toBe(1);
    expect(await waitingNow(scripted)).toEqual(ids.slice(3));
    expect(stopsLogged(scripted)).toEqual([
      {
        failure: 'addresses-refused',
        reason: 'the mail server refuses the address of one letter after another',
        problemCode: 'MAILBOX-07',
      },
    ]);
    expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toHaveLength(2);
    expect(scripted.timers.count).toBe(0);
  });

  it('costs two when it takes none, although the send could have ended with the first', async () => {
    const { scripted, letters, tried } = await reminders(20, () => 'no such address');
    const lost = letters.slice(0, 2).map(idOf);
    expect(await send(scripted, { sendAllTheSame: true })).toMatchObject({
      bounced: lost,
      doubtfulBounces: lost,
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
    expect(tried).toHaveLength(2);
  });

  it('stops nothing with one address that is refused, nor with several that are not in a row', async () => {
    const dead = [3, 5, 9];
    const { scripted, letters } = await reminders(12, (at) =>
      dead.includes(at) ? 'no such address' : 'taken',
    );
    const result = await send(scripted);
    expect(result).toEqual({
      ...NOTHING_WENT,
      sent: letters.filter((_, at) => !dead.includes(at + 1)).map(idOf),
      bounced: dead.map((at) => letters[at - 1]).map((letter) => letter && idOf(letter)),
      mayHaveGone: 'none',
    });
    expect(scripted.isInterrupted).toBe(false);
  });

  it('stops nothing with two refusals of the same address, or with a letter between that was refused for its text', async () => {
    const twice = await reminders(8, (at) => ([3, 4].includes(at) ? 'no such address' : 'taken'));
    const [third, fourth] = twice.letters.slice(2, 4);
    twice.scripted.edit(({ brokers, requests }) => {
      const brokerOf = (ref = ''): Record<string, unknown> =>
        brokers[String(requests[ref]?.['broker'])] ?? {};
      Object.assign(brokerOf(third?.ref), { email: brokerOf(fourth?.ref)['email'] });
    });
    const between = await reminders(8, (at) =>
      at === 4 ? 'not now' : [3, 5].includes(at) ? 'no such address' : 'taken',
    );
    for (const { scripted } of [twice, between]) {
      const result = await send(scripted);
      expect(result).toMatchObject({ bounced: [{}, {}], doubtfulBounces: [], mayHaveGone: 'none' });
      expect(result).not.toHaveProperty('stopped');
      expect(scripted.isInterrupted).toBe(false);
    }
  });

  it('counts a refusal at the end of the last call with the first one of the next', async () => {
    const scripted = new ScriptedUpstream(onTestFinished, {
      fdb_status: answers({ by_state: {} }),
      // Upstream tries an answer that was refused for its text once more, after all others.
      fdb_send: sending(({ followUp }) =>
        followUp === undefined
          ? 'no such address'
          : followUp === 'answer-wants_id'
            ? 'not now'
            : 'taken',
      ),
    });
    writeFirstLetters(scripted, 25);
    waitsBetweenLetters(scripted);
    expect(await send(scripted)).toMatchObject({
      sent: [{}, {}],
      bounced: [{}, {}],
      refused: [{ followUp: 'answer-wants_id' }],
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toBe(2);
    expect(scripted.isInterrupted).toBe(true);
  });

  it('is left alone when no letter of the batch is left', async () => {
    const { scripted } = await reminders(4, (at) => (at > 3 ? 'no such address' : 'taken'));
    const result = await send(scripted, { sendAllTheSame: true });
    // The fourth reminder is refused, and so is the first letter, the last of all.
    expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
    expect(result.bounced).toHaveLength(2);
    expect(scripted.isInterrupted).toBe(false);
  });

  it('is left alone when all that is left waited beside a letter that it refused', async () => {
    const { scripted } = await reminders(3, (at) => (at > 2 ? 'no such address' : 'taken'));
    // An answer waits for the request of the one first letter, and it is the fourth to go.
    const first = (await recordOf(scripted)).waiting.find(({ followUp }) => followUp === undefined);
    scripted.edit((state) => {
      state.mail.push({ ...state.mail[2], ref: first?.ref, label: 'answer-other' });
    });
    const result = await send(scripted, { sendAllTheSame: true });
    expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
    expect(result.bounced).toHaveLength(3);
    expect(scripted.isInterrupted).toBe(false);
  });

  it('leaves none in doubt of what was taken off the queue with a letter that it refused', async () => {
    const { scripted, letters, tried } = await reminders(10, (at) =>
      at > 1 ? 'no such address' : 'taken',
    );
    // Another answer waits for the request of the third letter, at the end of the queue.
    scripted.edit((state) => {
      state.mail.push({ ...state.mail[2], label: 'answer-wants_id' });
    });
    const other = { ref: letters[2]?.ref, followUp: 'answer-wants_id' };
    expect((await recordOf(scripted)).waiting).toContainEqual(expect.objectContaining(other));
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
    expect(result.bounced).toHaveLength(3);
    expect(result.bounced).toContainEqual(other);
    expect(result).not.toHaveProperty('stoppedAt');
    expect(tried).toHaveLength(3);
  });
});

describe('[failure-contract] a stop that misses the pause between two letters', () => {
  const refusesAfterOne = (at: number): Taken => (at === 1 ? 'taken' : 'no such address');

  /** Upstream never writes into the file, but whatever is there is no reason to stop. */
  it.each([
    [1_300, 'stops in the same pause', 3],
    [1_400, 'waits for the next one', 4],
    [1_900, 'waits for the next one', 4],
  ])(
    'when the record cannot be read until %i ms of the pause are over, it %s',
    async (readableAfter, _what, count) => {
      let saved = '';
      const { scripted, tried } = await reminders(20, refusesAfterOne, (passed, { length }) => {
        if (length !== 3) return;
        if (passed === 0) saved = scripted.replaceRecord('{"requests": {"re');
        if (passed === readableAfter) scripted.replaceRecord(saved);
      });
      const result = await send(scripted);
      expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
      expect(tried).toHaveLength(count);
      expect(result.bounced).toHaveLength(count - 1);
      expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toHaveLength(2);
    },
  );

  it('never stops upstream because the record is gone or damaged', async () => {
    let saved = '';
    const { scripted } = await reminders(
      6,
      () => 'taken',
      (passed, { length }) => {
        if (passed === 0) {
          saved = scripted.replaceRecord('[]');
          if (length === 2) scripted.removeRecord();
        }
        if (passed === PAUSE_MS - 100) scripted.writeRecord(saved);
      },
    );
    const result = await send(scripted);
    expect(result.sent).toHaveLength(7);
    expect(result).not.toHaveProperty('stopped');
    expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toEqual([]);
  });

  it('says that the next letter may have gone when the interrupt went out too late', async () => {
    const { scripted, letters } = await reminders(20, refusesAfterOne);
    // The machine stood still between the look at the clock and the signal.
    scripted.beforeInterrupt = () => {
      scripted.standStill(PAUSE_MS);
    };
    const ids = letters.map(idOf);
    expect(await send(scripted)).toEqual({
      ...NOTHING_WENT,
      sent: ids.slice(0, 1),
      bounced: ids.slice(1, 3),
      doubtfulBounces: ids.slice(1, 3),
      stopped: 'addresses-refused',
      mayHaveGone: 'one',
      stoppedAt: ids[3],
    });
  });

  it('says so too when upstream wrote something after the last look', async () => {
    const { scripted } = await reminders(20, refusesAfterOne);
    scripted.beforeInterrupt = () => {
      scripted.edit((state) => Object.assign(state, { lists: 'another one' }));
    };
    expect(await send(scripted)).toMatchObject({
      stopped: 'addresses-refused',
      mayHaveGone: 'one',
      stoppedAt: { followUp: 'reminder' },
    });
  });

  // The first of them ends with the record as it was at the interrupt.
  it.each([4, 6])(
    'says that the letter may have gone that upstream was at when the system did not let the interrupt out, letter %i',
    async (endsAt) => {
      const { scripted, letters, tried } = await reminders(20, (at) => {
        // It ends for a reason of its own, in the middle of a letter.
        if (at === endsAt) throw new UpstreamMcpError('stopped', 'Upstream stopped');
        return refusesAfterOne(at);
      });
      scripted.refusesSignals = true;
      const ids = letters.map(idOf);
      expect(await send(scripted)).toEqual({
        ...NOTHING_WENT,
        sent: ids.slice(0, 1),
        bounced: ids.slice(1, endsAt - 1),
        doubtfulBounces: ids.slice(1, endsAt - 1),
        stopped: 'addresses-refused',
        mayHaveGone: 'one',
        stoppedAt: ids[endsAt - 1],
      });
      expect(tried).toHaveLength(endsAt);
    },
  );

  it('is not taken for a pause when the record changes without a letter', async () => {
    let isChanged = false;
    const { scripted, tried } = await reminders(20, refusesAfterOne, (passed, { length }) => {
      if (length !== 2 || passed !== 500) return;
      isChanged = true;
      scripted.edit((state) => Object.assign(state, { lists: 'another one' }));
    });
    expect(await send(scripted)).toMatchObject({
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
    expect(isChanged).toBe(true);
    expect(tried).toHaveLength(3);
  });

  it('counts the pause from before each look, however long that takes', async () => {
    const { home, timers, edit } = new ScriptedUpstream(onTestFinished);
    let told = 0;
    /** How late it is after a look at the clock. */
    let [late, takes] = [0, 0];
    const interrupted: number[] = [];
    const now = (): number => {
      const at = timers.now() + late;
      late += takes;
      return at;
    };
    const watch = new SendWatch({
      home,
      timers: { now, after: (milliseconds, callback) => timers.after(milliseconds, callback) },
      consent: { whyNot: () => Promise.resolve(undefined) },
      soFar: () => ({
        told,
        isThrough: false,
        why: new MailStop({ stopped: 'addresses-refused', reason: 'synthetic' }),
      }),
      interrupt: () => interrupted.push(now()) > 0,
    });
    onTestFinished(() => {
      watch.end();
    });
    const look = async (): Promise<void> => {
      await timers.advance(100);
      await vi.waitFor(() => {
        expect(timers.count + interrupted.length).toBeGreaterThan(0);
      });
    };
    const letterIsDone = (): void => {
      told += 1;
      edit((state) => Object.assign(state, { lists: told }));
    };
    await look();
    takes = 1_600;
    await look();
    takes = 0;
    // At any moment since the last look began, so this pause can be nearly over.
    letterIsDone();
    await look();
    expect(interrupted).toEqual([]);
    letterIsDone();
    await look();
    expect(interrupted).toEqual([2_000]);
    expect(timers.count).toBe(0);
  });

  it('looks no more once the call is over, whatever ended it', async () => {
    const controller = new AbortController();
    const stoppedByApp = await reminders(20, refusesAfterOne, (passed, { length }) => {
      if (length === 2 && passed === 1_000) {
        controller.abort();
        throw new UpstreamMcpError('cancelled', 'Upstream was told to stop');
      }
    });
    expect(await send(stoppedByApp.scripted, {}, heldUntil(controller.signal))).toMatchObject({
      stopped: 'interrupted',
      mayHaveGone: 'one',
      bounced: [{}],
    });
    expect(stoppedByApp.scripted.timers.count).toBe(0);
    expect(stoppedByApp.scripted.isInterrupted).toBe(false);
  });
});

describe('[consent] a consent that ends while letters go out', () => {
  const REASON = 'the person has no consent, or not the one that this send began with';

  it('ends the send in the pause after the third of 20 reminders, and nothing may have gone', async () => {
    const { scripted, letters, tried } = await reminders(
      20,
      () => 'taken',
      async (_, { length }) => {
        if (length === 3) await takeBack(scripted.people, person);
      },
    );
    const ids = letters.map(idOf);
    expect(await send(scripted)).toEqual({
      ...NOTHING_WENT,
      sent: ids.slice(0, 3),
      stopped: 'no-consent',
      mayHaveGone: 'none',
    });
    expect(tried).toHaveLength(3);
    expect(await waitingNow(scripted)).toEqual(ids.slice(3));
    // No code: nothing is broken, and only the person can agree again.
    expect(stopsLogged(scripted)).toEqual([{ failure: 'no-consent', reason: REASON }]);
    expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toHaveLength(1);
  });

  it('lets one more go when it was taken back late in a pause', async () => {
    const { scripted, tried } = await reminders(
      20,
      () => 'taken',
      async (passed, { length }) => {
        if (length === 3 && passed === 1_000) await takeBack(scripted.people, person);
      },
    );
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'no-consent', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(4);
    expect(tried).toHaveLength(4);
  });

  it.each([
    [
      'was given again since',
      async ({ people }: ScriptedUpstream) => {
        await takeBack(people, person);
        const { profileVersion = 0 } = (await people.find(person)) ?? {};
        expect(await people.addConsent(person, profileVersion, A_CONSENT)).toBe(true);
      },
      { reason: REASON },
    ],
    [
      'is for other details by now',
      async ({ people }: ScriptedUpstream) => {
        const profile = { name: 'Zoë Newname', email: 'zoe@example.org', place: 'australia' };
        await people.changeProfile(person, 1, { profile });
      },
      { reason: REASON },
    ],
    [
      'went with the person',
      async ({ people }: ScriptedUpstream) => {
        await people.removeWithoutFolder(person);
      },
      { reason: REASON },
    ],
    [
      'cannot be read any more',
      ({ people }: ScriptedUpstream) => {
        people.makeUnreadable(person);
      },
      {
        reason: 'nobody can tell whether the person still has a consent',
        error: 'UnreadablePersonError',
        code: 'UNREADABLE_VALUE',
      },
    ],
  ])('ends the send when it %s', async (_what, change, fields) => {
    const { scripted } = await reminders(
      20,
      () => 'taken',
      async (passed, { length }) => {
        if (length === 3 && passed === 0) await change(scripted);
      },
    );
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'no-consent', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(3);
    expect(stopsLogged(scripted)).toMatchObject([{ failure: 'no-consent', ...fields }]);
    expect(scripted.logger.contains(person)).toBe(false);
  });

  it('goes on when only the settings of the person change', async () => {
    const { scripted } = await reminders(
      5,
      () => 'taken',
      async (_, { length }) => {
        if (length === 2) await scripted.people.changeSettings(person, { displayName: 'Zed' });
      },
    );
    const result = await send(scripted);
    expect(result.sent).toHaveLength(6);
    expect(result).not.toHaveProperty('stopped');
  });

  it('is asked for once in each pause, and stops the next one when the answer comes too late for this', async () => {
    const asked: number[] = [];
    let answer: ((person: undefined) => void) | undefined;
    const { scripted, tried } = await reminders(
      20,
      () => 'taken',
      (passed, { length }) => {
        if (length === 3 && passed === PAUSE_MS - 200) answer?.(undefined);
      },
    );
    const find = scripted.people.find.bind(scripted.people);
    scripted.people.find = (id) => {
      asked.push(tried.length);
      return tried.length === 3
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : find(id);
    };
    const result = await send(scripted, { sendAllTheSame: true });
    expect(result).toMatchObject({ stopped: 'no-consent', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(4);
    // At the start, before the call, and in each pause until the answer came.
    expect(asked).toEqual([0, 0, 1, 2, 3]);
  });

  it('counts as one that nobody can tell about when there is no answer until the next pause', async () => {
    const { scripted, tried } = await reminders(20);
    const find = scripted.people.find.bind(scripted.people);
    scripted.people.find = (id) => (tried.length === 2 ? new Promise(() => undefined) : find(id));
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'no-consent', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(3);
    expect(stopsLogged(scripted)).toMatchObject([
      { reason: 'nobody can tell whether the person still has a consent' },
    ]);
  });

  it('says that the mail server refuses when both are so', async () => {
    const { scripted } = await reminders(
      20,
      (at) => (at === 1 ? 'taken' : 'no such address'),
      async (_, { length }) => {
        if (length === 3) await takeBack(scripted.people, person);
      },
    );
    expect(await send(scripted)).toMatchObject({
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
  });

  it('does not forget why it has to stop when it was too late for one pause, whatever comes after that', async () => {
    let saved = '';
    let agrees: () => void = () => undefined;
    const { scripted, tried } = await reminders(
      20,
      (at) => (at <= 2 ? 'no such address' : 'taken'),
      (passed, { length }) => {
        if (length !== 2) return;
        if (passed === 0) saved = scripted.replaceRecord('');
        if (passed === PAUSE_MS - 400) scripted.replaceRecord(saved);
        if (passed === PAUSE_MS - 200) agrees();
      },
    );
    const find = scripted.people.find.bind(scripted.people);
    scripted.people.find = async (id) => {
      if (tried.length === 1) await new Promise<void>((resolve) => (agrees = resolve));
      return find(id);
    };
    const result = await send(scripted, { sendAllTheSame: true });
    expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
    expect([result.bounced.length, result.sent.length]).toEqual([2, 1]);
  });

  it('stops nothing when every letter went by then', async () => {
    const { scripted, letters } = await reminders(3, (at) => {
      if (at === 4) void takeBack(scripted.people, person);
      return 'taken';
    });
    const result = await send(scripted);
    expect(result).toEqual({ ...NOTHING_WENT, sent: letters.map(idOf), mayHaveGone: 'none' });
  });
});

describe('[consent] a send that has no consent before a letter goes', () => {
  it.each([
    ['before it begins', 0, []],
    ['while the mail server is asked', 1, ['fdb_status']],
    ['after the first call', 2, ['fdb_status', 'fdb_send']],
  ] as const)('ends when the consent ends %s', async (_when, asked, done) => {
    const scripted = new ScriptedUpstream(onTestFinished, {
      fdb_status: answers({ by_state: {} }),
      fdb_send: async (args, self) => {
        const answer = await sending()(args, self);
        if (asked === 2) await takeBack(self.people, person);
        return answer;
      },
    });
    writeFirstLetters(scripted, 5);
    if (asked === 0) await takeBack(scripted.people, person);
    if (asked === 1) {
      scripted.mailCheck.whileAsked = async () => {
        await takeBack(scripted.people, person);
      };
    }
    const { waiting } = await recordOf(scripted);
    const result = await send(scripted);
    expect(result).toEqual({
      ...NOTHING_WENT,
      // The follow-ups, and the first letter that tries the mail server.
      sent: asked === 2 ? waiting.slice(0, 4).map(idOf) : [],
      stopped: 'no-consent',
      mayHaveGone: 'none',
    });
    expect(scripted.calls.map(([tool]) => tool)).toEqual(done);
    expect(scripted.mailCheck.asked).toHaveLength(asked === 0 ? 0 : 1);
  });

  it('is a result, and not a failure, when the person cannot be read or the database fails', async () => {
    for (const error of [
      new UnreadablePersonError(person, 'person.other_emails'),
      new Error('marker'),
    ]) {
      const { scripted } = await reminders(2);
      scripted.people.find = () => Promise.reject(error);
      expect(await send(scripted)).toEqual({
        ...NOTHING_WENT,
        stopped: 'no-consent',
        mayHaveGone: 'none',
      });
      expect(scripted.calls).toEqual([]);
      expect(stopsLogged(scripted)).toHaveLength(1);
      expect(scripted.logger.contains('marker')).toBe(false);
      expect(scripted.logger.contains(person)).toBe(false);
    }
  });

  it('does not hide that a person has no details yet', async () => {
    const { scripted } = await reminders(2);
    await takeBack(scripted.people, person);
    scripted.removeRecord();
    const options = { approved: [], acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
    expect(
      await failureOf(scripted.gateway.sendQueued(person, MAILBOX, options, HELD)),
    ).toMatchObject({ problem: 'refused' });
  });
});
