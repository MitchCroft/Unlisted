import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  asRequestRef,
  UpstreamError,
  type JobHold,
  type LetterId,
  type SendOptions,
  type SendResult,
  type WaitingLetter,
} from '@unlisted/core';
import { EVERY_BROKER, HELD, heldUntil, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError, type ToolResult } from '../mcp/index.js';
import { MAILBOX, MARKER_PASSWORD } from './every-method.test-helper.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
  type Answers,
} from './scripted-upstream.test-helper.js';
import { recordOf, sending, writeFirstLetters } from './send-scripted.test-helper.js';

/** The recorded folder has 3 follow-ups that wait, and this many first letters. */
function withFirstLetters(
  count: number,
  tools: Readonly<Record<string, Answers>> = {},
): ScriptedUpstream {
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_status: answers({ by_state: {} }),
    fdb_send: sending(),
    ...tools,
  });
  writeFirstLetters(scripted, count);
  return scripted;
}

async function send(
  scripted: ScriptedUpstream,
  more: Partial<SendOptions> = {},
  hold: JobHold = HELD,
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

const sends = ({ calls }: ScriptedUpstream): Readonly<Record<string, string>>[] =>
  calls.filter(([tool]) => tool === 'fdb_send').map(([, args]) => args);
const problems = ({ logger }: ScriptedUpstream): unknown[] =>
  logger.entries.filter(({ level }) => level !== 'info');
const idOf = ({ ref, followUp }: LetterId): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});

/** Is asked about each letter in turn. */
const nth = (
  decide: (at: number, letter: WaitingLetter) => ReturnType<Parameters<typeof sending>[0] & object>,
): Answers => {
  let at = 0;
  return sending((letter) => {
    at += 1;
    return decide(at, letter);
  });
};

describe('[consent-send-queue] sending in batches', () => {
  it('sends 25 first letters and 3 answers as 1, 10, 10 and 4, with all answers in the first', async () => {
    const limits: (number | undefined)[] = [];
    const scripted = withFirstLetters(25, {
      fdb_send: (args, self) => {
        limits.push(self.timeouts.get('fdb_send'));
        return sending()(args, self);
      },
    });
    const { waiting } = await recordOf(scripted);
    expect(waiting).toHaveLength(28);

    expect(await send(scripted)).toEqual({
      sent: waiting.map(idOf),
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toEqual([
      { limit: '1', accept_warning: 'yes' },
      { limit: '10', accept_warning: 'yes' },
      { limit: '10', accept_warning: 'yes' },
      { limit: '4', accept_warning: 'yes' },
    ]);
    // Longer with each letter that really goes, answers included.
    expect(limits).toEqual([4, 10, 10, 4].map((letters) => 120_000 + letters * 30_000));
    expect((await recordOf(scripted)).waiting).toEqual([]);
    expect(problems(scripted)).toEqual([]);
  });

  it('counts the first letters of all batches against the limit', async () => {
    const scripted = withFirstLetters(25);
    expect((await send(scripted, { limit: 12 })).sent).toHaveLength(15);
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['1', '10', '1']);
  });

  it('sends no more than the limit when a letter leaves the queue without being tried', async () => {
    // It counts as one of them.
    for (const [limit, limits] of [
      [1, ['1']],
      [10, ['1', '8']],
    ] as const) {
      const scripted = withFirstLetters(25, {
        fdb_send: sending(({ ref }) => (ref === 'req-00000018' ? 'no such address' : 'taken')),
      });
      scripted.edit((state) => {
        // The answer goes in the first batch, and its first letter would be the last of all.
        state.mail.push({ ...state.mail[0], ref: 'req-00000018', label: 'answer-other' });
      });
      const result = await send(scripted, { limit });
      expect(result.sent).toHaveLength(3 + Math.max(1, limit - 1));
      expect(result.bounced).toHaveLength(2);
      expect(sends(scripted).map((args) => args['limit'])).toEqual(limits);
    }
  });

  it('sends no more than the limit when upstream keeps an answer back', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: sending(({ followUp }) =>
        followUp === 'final-notice' ? 'kept back by upstream' : 'taken',
      ),
    });
    const result = await send(scripted, { limit: 10 });
    expect(result).toMatchObject({ bounced: [], refused: [], mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(12);
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['1', '9']);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses a limit of %s and starts nothing', async (limit) => {
    const scripted = withFirstLetters(1);
    await expect(send(scripted, { limit })).rejects.toMatchObject({ problem: 'refused' });
    expect(scripted.jobs).toBe(0);
  });

  it('makes no call without the consent while first letters wait, although upstream would not ask', async () => {
    const scripted = withFirstLetters(25);
    scripted.edit((state) => Object.assign(state, { letters_warning_accepted: true }));
    expect(await send(scripted, { acceptFirstLetterWarning: false, chosen: EVERY_BROKER })).toEqual(
      {
        sent: [],
        bounced: [],
        doubtfulBounces: [],
        refused: [],
        heldForConsent: 25,
        mayHaveGone: 'none',
      },
    );
    expect(sends(scripted)).toEqual([]);
  });

  it('does not count a first letter that upstream leaves to the person', async () => {
    const scripted = withFirstLetters(1);
    scripted.edit(({ requests, brokers }) => {
      const broker = brokers[String(requests['req-c6348835']?.['broker'])];
      Object.assign(broker ?? {}, { unseen: true });
    });
    const { waiting } = await recordOf(scripted);
    expect(waiting.filter(({ byHandOnly }) => byHandOnly)).toHaveLength(1);

    const result = await send(scripted, { acceptFirstLetterWarning: false, chosen: EVERY_BROKER });
    expect(result).toMatchObject({ heldForConsent: 0, mayHaveGone: 'none' });
    expect(result.sent).toEqual(waiting.filter(({ byHandOnly }) => !byHandOnly).map(idOf));
    // Without a first letter in it, the call says nothing about the consent.
    expect(sends(scripted)).toEqual([{ limit: '1' }]);
  });

  it('does not count one that upstream leaves to the person among those held for the consent', async () => {
    const scripted = withFirstLetters(3);
    scripted.edit(({ brokers }) => {
      Object.assign(brokers['me-copy-1'] ?? {}, { unseen: true });
    });
    const result = await send(scripted, { acceptFirstLetterWarning: false, chosen: EVERY_BROKER });
    expect(result).toMatchObject({ sent: [], heldForConsent: 2 });
    expect(sends(scripted)).toEqual([]);
  });

  it('makes no call when nothing waits', async () => {
    const scripted = withFirstLetters(1);
    scripted.edit((state) => {
      state.mail = [];
      delete state.requests['req-c6348835'];
    });
    expect(await send(scripted)).toMatchObject({ sent: [], mayHaveGone: 'none' });
    expect(scripted.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
  });

  it('compares again before each batch, and stops when a letter changed or came', async () => {
    for (const change of ['changed', 'came'] as const) {
      const scripted = withFirstLetters(25, {
        fdb_send: async (args, self) => {
          const answer = await sending()(args, self);
          self.edit(({ requests }) => {
            const last = requests[`req-${(24).toString(16).padStart(8, '0')}`];
            if (last === undefined) throw new Error('Expected a letter');
            if (change === 'changed') last['subject'] = 'marker';
            else requests['req-ffffffff'] = { ...last, ref: 'req-ffffffff' };
          });
          return answer;
        },
      });
      const result = await send(scripted);
      expect(result).toMatchObject({ stopped: 'letters-changed', mayHaveGone: 'none' });
      expect(result).not.toHaveProperty('stoppedAt');
      expect(result.sent).toHaveLength(4);
      expect(sends(scripted)).toHaveLength(1);
      expect(problems(scripted)).toEqual([
        {
          level: 'warn',
          message: 'Sending mail stopped',
          fields: {
            failure: 'letters-changed',
            reason: 'what waits is not what the person agreed to',
          },
        },
      ]);
    }
  });

  it('asks before each call and before the mail server is asked whether the job is still its own, and does nothing after a no', async () => {
    const steps = ['fdb_status', 'the mail server', 'fdb_send', 'fdb_send'];
    for (const yes of [0, 1, 2, 3, 4]) {
      const scripted = withFirstLetters(25);
      const done = (): string[] => {
        const [first, ...sends] = scripted.calls.map(([tool]) => tool);
        const asked = scripted.mailCheck.asked.map(() => 'the mail server');
        return [...(first === undefined ? [] : [first]), ...asked, ...sends];
      };
      const doneBefore: string[][] = [];
      const hold = {
        stop: NEVER_STOPS,
        confirm: () => {
          doneBefore.push(done());
          return Promise.resolve(doneBefore.length <= yes);
        },
      };
      const result = await send(scripted, {}, hold);
      expect(done()).toEqual(steps.slice(0, yes));
      expect(doneBefore).toEqual(Array.from({ length: yes + 1 }, (_, at) => steps.slice(0, at)));
      expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
      expect(result).not.toHaveProperty('stoppedAt');
      expect(result.sent).toHaveLength([0, 0, 0, 4, 14][yes] ?? -1);
      expect(problems(scripted)).toHaveLength(1);
    }
  });
});

describe('[consent-send-queue] what became of each letter', () => {
  it('tells sent, bounced and refused apart, and logs only how many', async () => {
    const scripted = withFirstLetters(4, {
      fdb_send: nth((at) => (at === 2 ? 'no such address' : at === 5 ? 'not now' : 'taken')),
    });
    const { waiting } = await recordOf(scripted);
    const ids = waiting.map(idOf);
    expect(await send(scripted)).toEqual({
      sent: [ids[0], ids[2], ids[3], ids[5], ids[6]],
      bounced: [ids[1]],
      doubtfulBounces: [],
      refused: [ids[4]],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toHaveLength(2);
    expect((await recordOf(scripted)).waiting.map(idOf)).toEqual([ids[4]]);
    expect(problems(scripted)).toEqual([
      {
        level: 'warn',
        message: 'The mail server did not take every letter',
        fields: { sent: 5, bounced: 1, doubtful: 0, refused: 1 },
      },
    ]);
  });

  it('does not try a refused first letter again, and tries a refused answer once with each batch', async () => {
    const tried: string[] = [];
    const answer = 'answer-wants_id';
    const scripted = withFirstLetters(25, {
      fdb_send: nth((at, letter) => {
        tried.push(JSON.stringify(idOf(letter)));
        return letter.followUp === answer || at === 6 ? 'not now' : 'taken';
      }),
    });
    const result = await send(scripted);
    expect(result.sent).toHaveLength(26);
    expect(result.refused).toHaveLength(2);
    // Every call takes all answers along.
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['1', '10', '10', '4']);
    const again = tried.filter((name, at) => tried.indexOf(name) !== at);
    expect(again).toEqual(
      Array.from({ length: 3 }, () => expect.stringContaining(answer) as string),
    );
  });

  it('names a letter as sent, and no longer as refused, when a later call took it', async () => {
    let refusals = 0;
    const scripted = withFirstLetters(11, {
      fdb_send: sending(({ followUp }) => {
        if (followUp !== 'answer-wants_id' || refusals > 0) return 'taken';
        refusals += 1;
        return 'not now';
      }),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ refused: [], mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(14);
    // Last, as it went.
    expect(result.sent.at(-1)).toMatchObject({ followUp: 'answer-wants_id' });
  });

  it('does not say that an answer went which upstream only recorded along with the first letter', async () => {
    const scripted = withFirstLetters(1, {
      fdb_send: sending(({ followUp }) => (followUp === 'answer-wants_id' ? 'not now' : 'taken')),
    });
    scripted.edit(({ requests }) => {
      // Its letter goes again to a new address.
      Object.assign(requests['req-55598c7a'] ?? {}, { state: 'draft' });
    });
    const result = await send(scripted);
    expect(result.refused).toEqual([{ ref: 'req-55598c7a', followUp: 'answer-wants_id' }]);
    expect(result.sent).toContainEqual({ ref: 'req-55598c7a' });
    expect(result.sent).not.toContainEqual({ ref: 'req-55598c7a', followUp: 'answer-wants_id' });
    expect((await recordOf(scripted)).waiting).toEqual([]);
  });

  it('counts all that waits for a request as bounced when its address does not exist, and goes on with the others', async () => {
    const scripted = withFirstLetters(14, {
      fdb_send: sending(({ ref }) => (ref === 'req-0000000d' ? 'no such address' : 'taken')),
    });
    scripted.edit((state) => {
      // It is the last first letter, so it is not in the first batch. Its answer is.
      state.mail.push({ ...state.mail[0], ref: 'req-0000000d', label: 'answer-other' });
    });
    const result = await send(scripted);
    expect(result).toMatchObject({
      bounced: [{ ref: 'req-0000000d', followUp: 'answer-other' }, { ref: 'req-0000000d' }],
      mayHaveGone: 'none',
    });
    expect(result.sent).toHaveLength(16);
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['1', '10', '2']);
  });

  it.each([
    ['form', 'https://broker.example.org'],
    ['bounced', undefined],
  ])(
    'counts nothing as sent that waited beside a letter that bounced, with a request that then is %s',
    async (state, website) => {
      const ref = asRequestRef('req-c6348835');
      const scripted = withFirstLetters(1, {
        fdb_send: sending(({ followUp }) =>
          followUp === 'answer-other' ? 'no such address' : 'taken',
        ),
      });
      scripted.edit(({ brokers, requests, mail }) => {
        const broker = brokers[String(requests[ref]?.['broker'])] ?? {};
        delete broker['website'];
        if (website !== undefined) broker['website'] = website;
        for (const label of ['answer-other', 'reminder']) mail.push({ ...mail[0], ref, label });
      });
      const result = await send(scripted);
      expect(result).toMatchObject({
        bounced: [{ ref, followUp: 'answer-other' }, { ref, followUp: 'reminder' }, { ref }],
        doubtfulBounces: [],
        mayHaveGone: 'none',
      });
      expect(result.sent).toHaveLength(3);
      expect(result.sent).not.toContainEqual(expect.objectContaining({ ref }));
      const { requests } = await recordOf(scripted);
      expect(requests.find((each) => each.ref === ref)?.state).toBe(state);
    },
  );

  it('ends when upstream keeps back what is left, for a reason that the record does not show', async () => {
    const scripted = withFirstLetters(1, { fdb_send: () => ({ ok: true, value: { sent: [] } }) });
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toHaveLength(1);
  });
});

/** An earlier send got these refused, so upstream takes them last. */
function refusedBefore(scripted: ScriptedUpstream, refs: readonly string[]): void {
  scripted.edit(({ requests }) => {
    for (const ref of refs) Object.assign(requests[ref] ?? {}, { send_refused: true });
  });
}

const limitsOf = (scripted: ScriptedUpstream): (string | undefined)[] =>
  sends(scripted).map(({ limit }) => limit);
const answersRefused = sending(({ followUp }) => (followUp === undefined ? 'taken' : 'not now'));
const WENT_ON = 'Sending mail went on after an error';

describe('[failure-contract] three letters in a row that the mail server refuses for their text', () => {
  const IN_A_ROW = 'the mail server refused several letters in a row';

  it('end the send while others did not have their turn', async () => {
    const scripted = withFirstLetters(25, { fdb_send: answersRefused });
    const { waiting } = await recordOf(scripted);
    const result = await send(scripted);
    expect(result).toEqual({
      sent: [],
      bounced: [],
      doubtfulBounces: [],
      refused: waiting.slice(0, 3).map(idOf),
      heldForConsent: 0,
      stopped: 'interrupted',
      mayHaveGone: 'none',
    });
    expect(limitsOf(scripted)).toEqual(['1']);
    expect(problems(scripted)).toMatchObject([
      { message: 'Sending mail stopped', fields: { failure: 'interrupted', reason: IN_A_ROW } },
      { fields: { refused: 3 } },
    ]);

    // They go last from now on, so they are in nobody's way.
    const next = await send(scripted);
    expect(next.sent).toEqual(waiting.slice(3).map(idOf));
    expect(next.refused).toEqual(result.refused);
    expect(next).toMatchObject({ mayHaveGone: 'none' });
    expect(next).not.toHaveProperty('stopped');
    expect(limitsOf(scripted).slice(1)).toEqual(['1', '10', '10', '4']);
    expect(problems(scripted).slice(2)).toEqual([
      { level: 'warn', message: WENT_ON, fields: { failure: 'interrupted', reason: IN_A_ROW } },
      {
        level: 'warn',
        message: 'The mail server did not take every letter',
        fields: { sent: 25, bounced: 0, doubtful: 0, refused: 3 },
      },
    ]);
  });

  it.each([
    undefined,
    // The mail server's answer to the end of the connection takes the place of what upstream says.
    'Your email provider stopped sending: it limits how many emails you may send, and said "4.3.2 marker". That email did not go out.',
    "That did not work: (502, b'5.5.2 marker')",
  ])(
    "are in nobody's way either when there are more of them, and the end says that not all were tried, with the last words %s",
    async (words) => {
      const scripted = withFirstLetters(25, {
        fdb_send: sending(({ followUp }) => (followUp === undefined ? 'taken' : 'not now'), words),
      });
      const { waiting } = await recordOf(scripted);
      const [first] = waiting;
      scripted.edit((state) => {
        for (const label of ['answer-other', 'answer-wants_form']) {
          state.mail.push({ ...state.mail[0], ref: first?.ref, label });
        }
      });
      refusedBefore(
        scripted,
        waiting.slice(0, 3).map(({ ref }) => ref),
      );
      const result = await send(scripted);
      expect(result.sent).toHaveLength(25);
      expect(result.refused).toHaveLength(3);
      expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
      expect(result).not.toHaveProperty('stoppedAt');
      // The last one is for the two that never had their turn, and they do not get it.
      expect(limitsOf(scripted)).toEqual(['1', '10', '10', '4', '1']);
      expect(problems(scripted)).toContainEqual({
        level: 'warn',
        message: 'Sending mail stopped',
        fields: { failure: 'interrupted', reason: IN_A_ROW },
      });
    },
  );

  it.each([
    'Your email provider stopped sending: it limits how many emails you may send, and said "4.3.2 marker". That email did not go out.',
    "That did not work: (502, b'5.5.2 marker')",
  ])('are the reason also when the connection then ends with an error: %s', async (words) => {
    const scripted = withFirstLetters(25, {
      fdb_send: sending(({ followUp }) => (followUp === undefined ? 'taken' : 'not now'), words),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ sent: [], refused: [{}, {}, {}], mayHaveGone: 'none' });
    expect(result).toMatchObject({ stopped: 'interrupted' });
    expect(result).not.toHaveProperty('stoppedAt');
    expect(problems(scripted)).toContainEqual({
      level: 'warn',
      message: 'Sending mail stopped',
      fields: { failure: 'interrupted', reason: IN_A_ROW },
    });
  });

  /** Four answers wait, and this many first letters. */
  const withFourAnswers = async (count: number, fdb_send: Answers): Promise<ScriptedUpstream> => {
    const scripted = withFirstLetters(count, { fdb_send });
    const [first] = (await recordOf(scripted)).waiting;
    scripted.edit(({ mail }) => mail.push({ ...mail[0], ref: first?.ref, label: 'answer-other' }));
    return scripted;
  };

  it('are the reason that the send gives when others did not have their turn, also after the last call', async () => {
    const all = await withFourAnswers(
      1,
      sending(() => 'not now'),
    );
    expect(await send(all)).toMatchObject({ refused: [{}, {}, {}], stopped: 'interrupted' });
    // The two that are new to the mail server go first, and then one of the three. Two are left.
    const result = await send(all);
    expect(result).toMatchObject({
      sent: [],
      refused: [{}, {}, {}],
      stopped: 'interrupted',
      mayHaveGone: 'none',
    });
    expect(result).not.toHaveProperty('stoppedAt');
    expect((await recordOf(all)).waiting).toHaveLength(5);
    expect(problems(all)).toContainEqual({
      level: 'warn',
      message: 'Sending mail stopped',
      fields: { failure: 'interrupted', reason: IN_A_ROW },
    });
  });

  it('are the reason too when a later call comes to one of the letters that had no turn, and not to the other', async () => {
    let calls = 0;
    const server = sending(({ ref, followUp }) =>
      calls === 2 && ref === taken?.ref && followUp === taken.followUp ? 'taken' : 'not now',
    );
    const scripted = await withFourAnswers(1, (args, self) => {
      calls += 1;
      return server(args, self);
    });
    const { waiting } = await recordOf(scripted);
    const [taken, , , fourth] = waiting;
    refusedBefore(
      scripted,
      waiting.map(({ ref }) => ref),
    );
    // The first call ends before the fourth answer and the first letter, the second one after that answer.
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
    expect(result.sent).toEqual([taken].map((letter) => letter && idOf(letter)));
    expect(result.refused).toContainEqual(fourth && idOf(fourth));
    expect(result.refused).toHaveLength(3);
    expect((await recordOf(scripted)).waiting).toHaveLength(4);
  });

  it('are the reason too when as many first letters went as may go, and an answer did not have its turn', async () => {
    const scripted = await withFourAnswers(3, answersRefused);
    const { waiting } = await recordOf(scripted);
    refusedBefore(
      scripted,
      waiting.filter(({ followUp }) => followUp !== undefined).map(({ ref }) => ref),
    );
    expect(await send(scripted, { limit: 1 })).toMatchObject({
      sent: [{}],
      refused: [{}, {}, {}],
      stopped: 'interrupted',
      mayHaveGone: 'none',
    });
    expect(limitsOf(scripted)).toEqual(['1']);
  });

  it('are no reason when each letter had its turn in the end, or when only the limit holds letters back', async () => {
    for (const refusedFirstLetters of [0, 2]) {
      const scripted = withFirstLetters(3, { fdb_send: answersRefused });
      const { waiting } = await recordOf(scripted);
      // Two first letters come after the answers then.
      refusedBefore(
        scripted,
        [...waiting.slice(0, 3), ...waiting.slice(waiting.length - refusedFirstLetters)].map(
          ({ ref }) => ref,
        ),
      );
      const result = await send(scripted, { limit: 1 });
      expect(result).toMatchObject({ sent: [{}], refused: [{}, {}, {}] });
      expect(result).not.toHaveProperty('stopped');
    }
  });

  it('are three, and not two and one that the mail server does not take for now', async () => {
    const words =
      'Your email provider stopped sending: it limits how many emails you may send, and said "4.1.2 marker". That email did not go out.';
    let answers = 0;
    const scripted = withFirstLetters(25, {
      fdb_send: sending(({ followUp }) => {
        if (followUp === undefined) return 'taken';
        answers += 1;
        return answers === 3 ? { ok: false, reason: words } : 'not now';
      }),
    });
    const { waiting } = await recordOf(scripted);
    const those = waiting.slice(0, 3);
    refusedBefore(
      scripted,
      those.map(({ ref }) => ref),
    );
    expect(await send(scripted)).toMatchObject({
      sent: [{}],
      refused: those.slice(0, 2).map(idOf),
      stopped: 'refused-for-now',
      stoppedAt: those.map(idOf)[2],
      mayHaveGone: 'none',
    });
    expect(limitsOf(scripted)).toEqual(['1']);
  });

  it('do not make one count as sent that upstream did not come to', async () => {
    const scripted = withFirstLetters(1, {
      fdb_send: sending(({ ref, followUp }) =>
        followUp === undefined ? 'taken' : ref === 'req-55598c7a' ? 'no such address' : 'not now',
      ),
    });
    scripted.edit((state) => {
      const [mail] = state.mail;
      state.mail = [
        ['req-55598c7a', 'answer-wants_id'],
        ['req-3c050abf', 'answer-wants_id'],
        ['req-3c050abf', 'answer-other'],
        ['req-3c050abf', 'answer-wants_form'],
        ['req-55598c7a', 'reminder'],
      ].map(([ref, label]) => ({ ...mail, ref, label }));
    });
    refusedBefore(scripted, ['req-55598c7a', 'req-3c050abf']);
    // The address was refused, so upstream takes the reminder off its queue too. It never got to it.
    const result = await send(scripted);
    expect(result).toMatchObject({
      sent: [{ ref: 'req-c6348835' }],
      bounced: [
        { ref: 'req-55598c7a', followUp: 'answer-wants_id' },
        { ref: 'req-55598c7a', followUp: 'reminder' },
      ],
      refused: [{}, {}, {}],
      mayHaveGone: 'none',
    });
    expect(result).not.toHaveProperty('stopped');
  });

  it('end the send when a connection is lost after them, because then the next one may have gone', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: sending(
        ({ followUp }) => (followUp === undefined ? 'taken' : 'not now'),
        'It failed: Server not connected',
      ),
    });
    const { waiting } = await recordOf(scripted);
    const answers = waiting.slice(0, 3);
    scripted.edit((state) => {
      state.mail.push({ ...state.mail[0], ref: answers[2]?.ref, label: 'answer-other' });
    });
    refusedBefore(
      scripted,
      answers.map(({ ref }) => ref),
    );
    expect(await send(scripted)).toMatchObject({
      stopped: 'server-unreachable',
      mayHaveGone: 'one',
      stoppedAt: { ref: answers[2]?.ref, followUp: 'answer-other' },
    });
    expect(limitsOf(scripted)).toEqual(['1']);
  });

  it('do not end the send when they were the last of a batch, and do when the next one goes the same way', async () => {
    for (const [isRefused, limits, stopped] of [
      [(at: number) => at > 11 && at <= 14, ['1', '10', '10', '4'], undefined],
      [(at: number) => at > 11, ['1', '10', '10'], 'interrupted'],
    ] as const) {
      const scripted = withFirstLetters(25, {
        fdb_send: nth((at) => (isRefused(at) ? 'not now' : 'taken')),
      });
      const result = await send(scripted);
      expect(result.stopped).toBe(stopped);
      expect(result.refused).toHaveLength(stopped === undefined ? 3 : 6);
      expect(result.sent).toHaveLength(stopped === undefined ? 25 : 11);
      expect(result).toMatchObject({ mayHaveGone: 'none' });
      expect(limitsOf(scripted)).toEqual(limits);
    }
  });

  it("are in nobody's way either while upstream keeps a letter back", async () => {
    const scripted = withFirstLetters(25, {
      fdb_status: () => ({
        ok: true,
        value: { by_state: { 'outside current regional coverage, no further requests': 1 } },
      }),
      // Upstream passes over it before it counts, so another one goes in its place.
      fdb_send: async (args, self) => {
        const { waiting } = await recordOf(self);
        const isFirst = waiting.some(({ ref }) => ref === 'req-c6348835');
        return sending(({ ref, followUp }) =>
          ref === 'req-c6348835'
            ? 'kept back by upstream'
            : followUp === undefined
              ? 'taken'
              : 'not now',
        )({ ...args, limit: String(Number(args['limit']) + (isFirst ? 1 : 0)) }, self);
      },
    });
    const { waiting } = await recordOf(scripted);
    refusedBefore(
      scripted,
      waiting.slice(0, 3).map(({ ref }) => ref),
    );
    const result = await send(scripted);
    expect(result.sent).toHaveLength(24);
    expect(result.refused).toHaveLength(3);
    // The last call was for the letter that is kept back. Nothing else is left.
    expect(limitsOf(scripted)).toEqual(['1', '10', '10', '4', '1']);
    expect(result).not.toHaveProperty('stopped');
  });

  it('are no reason because of a letter that upstream went past and keeps back', async () => {
    const isKeptBack = ({ ref, followUp }: LetterId): boolean =>
      ref === 'req-c6348835' && followUp === undefined;
    let calls = 0;
    const scripted = withFirstLetters(3, {
      fdb_status: () => ({
        ok: true,
        value: { by_state: { 'outside current regional coverage, no further requests': 1 } },
      }),
      fdb_send: (args, self) => {
        calls += 1;
        return sending((letter) =>
          isKeptBack(letter)
            ? 'kept back by upstream'
            : letter.followUp !== undefined && calls === 1
              ? 'not now'
              : 'taken',
        )({ ...args, limit: '3' }, self);
      },
    });
    const { waiting } = await recordOf(scripted);
    refusedBefore(
      scripted,
      waiting.slice(0, 3).map(({ ref }) => ref),
    );
    const result = await send(scripted);
    expect(calls).toBeGreaterThan(1);
    expect(result).toMatchObject({ refused: [], mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(5);
    expect(result).not.toHaveProperty('stopped');
  });

  it('leave the first letters in batches of 10, so that a mail server that turns gets no more than one', async () => {
    const isAnswer = ({ followUp }: WaitingLetter): boolean => followUp === 'answer-wants_id';
    let first = 0;
    const scripted = withFirstLetters(60, {
      fdb_send: sending((letter) => {
        if (isAnswer(letter)) return 'not now';
        if (letter.followUp !== undefined) return 'taken';
        first += 1;
        return first < 25 ? 'taken' : 'no such address';
      }),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(26);
    // The 25th is in the batch of the 22nd to the 31st.
    expect(result.bounced).toHaveLength(7);
    expect(result.doubtfulBounces).toEqual(result.bounced);
    expect(limitsOf(scripted)).toEqual(['1', '10', '10', '10']);
  });
});

describe('[failure-contract] a letter that was refused for its text, and then another one for its address', () => {
  const ref = asRequestRef('req-55598c7a');
  const answer = { ref, followUp: 'answer-wants_id' };
  const reminder = { ref, followUp: 'reminder' };

  // Upstream takes all that waits for the request off its queue then, in the same call or in a later one.
  it.each([
    ['the answer before the reminder', [answer, reminder], 1],
    ['the reminder before the answer', [reminder, answer], 1],
    ['the reminder only in a later call', [answer, reminder], 2],
  ])('is named as bounced, because it no longer waits: %s', async (_, order, inCall) => {
    let calls = 0;
    const server = sending(({ followUp }) =>
      followUp === undefined
        ? 'taken'
        : followUp === 'reminder' && calls === inCall
          ? 'no such address'
          : 'not now',
    );
    const scripted = withFirstLetters(3, {
      fdb_send: (args, self) => {
        calls += 1;
        return server(args, self);
      },
    });
    scripted.edit((state) => {
      const [mail] = state.mail;
      state.mail = order.map(({ followUp: label }) => ({ ...mail, ref, label }));
    });
    const result = await send(scripted);
    expect(result.bounced).toHaveLength(2);
    expect(result.bounced).toEqual(expect.arrayContaining([answer, reminder]));
    expect(result).toMatchObject({ refused: [], mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(3);
    const { waiting } = await recordOf(scripted);
    expect(waiting).toEqual([]);
  });

  it('puts no address in doubt when nothing else went, because the mail server took the one of the first', async () => {
    const scripted = withFirstLetters(1, {
      fdb_send: sending(({ followUp }) =>
        followUp === 'reminder' ? 'no such address' : 'not now',
      ),
    });
    scripted.edit((state) => {
      delete state.requests['req-c6348835'];
      const [mail] = state.mail;
      state.mail = [answer, reminder].map(({ followUp: label }) => ({ ...mail, ref, label }));
    });
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: [answer, reminder],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
  });
});

describe('[failure-contract] a letter that was refused for its text and then tried again', () => {
  /** The mail server refuses the answer once. What it does the next time ends the send. */
  const refusedOnce = (then: () => ToolResult): Answers => {
    let refusals = 0;
    return sending(({ followUp }) => {
      if (followUp !== 'answer-wants_id') return 'taken';
      refusals += 1;
      return refusals === 1 ? 'not now' : then();
    });
  };
  const answer = { ref: asRequestRef('req-55598c7a'), followUp: 'answer-wants_id' };

  it.each([
    ['server-unreachable', 'one', 'It failed: Connection unexpectedly closed'],
    [
      'server-unreachable',
      'one',
      'Your mail server refused a letter with "marker" and closed the connection.',
    ],
    [
      'sending-limit',
      'none',
      'Your email provider stopped sending: it limits how many emails you may send, and said "too many".',
    ],
    ['interrupted', 'one', undefined],
  ] as const)(
    'ends the send with %s and "%s", and is only named as the one that it stopped at',
    async (stopped, mayHaveGone, reason) => {
      const scripted = withFirstLetters(25, {
        fdb_send: refusedOnce(() => (reason === undefined ? cutOff() : { ok: false, reason })),
      });
      const result = await send(scripted);
      expect(result).toMatchObject({ stopped, mayHaveGone, stoppedAt: answer, refused: [] });
      expect(result.sent).toHaveLength(13);
      // Going on would send it again.
      expect(limitsOf(scripted)).toEqual(['1', '10']);
      expect((await recordOf(scripted)).waiting).toContainEqual(expect.objectContaining(answer));
    },
  );
});

describe('[failure-contract] a mail server that answers the end of the connection with an error', () => {
  const AFTER_ALL = 'upstream ended with an error after the last letter had its result';
  const AT_THE_END = [
    'Your email provider stopped sending: it limits how many emails you may send, and said "4.3.2 marker".',
    "That did not work: (502, b'5.5.2 marker')",
    "That did not work: (250, b'2.0.0 marker')",
  ] as const;

  it.each(AT_THE_END)(
    'gets the other letters all the same, because each had its result: "%s"',
    async (words) => {
      const scripted = withFirstLetters(25, { fdb_send: sending(() => 'taken', words) });
      const { waiting } = await recordOf(scripted);
      expect(await send(scripted)).toEqual({
        sent: waiting.map(idOf),
        bounced: [],
        doubtfulBounces: [],
        refused: [],
        heldForConsent: 0,
        mayHaveGone: 'none',
      });
      expect(limitsOf(scripted)).toEqual(['1', '10', '10', '4']);
      // Once, and not with each batch.
      const [, code] = /\((\d+), /.exec(words) ?? [];
      const fields = { failure: 'interrupted', reason: AFTER_ALL };
      expect(problems(scripted)).toEqual([
        {
          level: 'warn',
          message: WENT_ON,
          fields: code === undefined ? fields : { ...fields, code: Number(code) },
        },
      ]);
      expect(scripted.logger.contains('marker')).toBe(false);
    },
  );

  it('does not wait for a letter that upstream leaves to the person', async () => {
    const scripted = withFirstLetters(3, { fdb_send: sending(() => 'taken', AT_THE_END[1]) });
    const { waiting } = await recordOf(scripted);
    const [byHand] = waiting;
    scripted.edit(({ requests, brokers }) => {
      const broker = brokers[String(requests[byHand?.ref ?? '']?.['broker'])];
      Object.assign(broker ?? {}, { unseen: true });
    });
    // So it is the last one, after all that upstream sends.
    refusedBefore(scripted, byHand === undefined ? [] : [byHand.ref]);
    const result = await send(scripted);
    expect(result.sent).toHaveLength(5);
    expect(result).not.toHaveProperty('stopped');
    expect(limitsOf(scripted)).toEqual(['1', '2']);
  });

  it.each(AT_THE_END)(
    'does not hide that it refuses the address of each letter, with "%s"',
    async (words) => {
      for (const letters of [1, 25]) {
        const scripted = withFirstLetters(letters, {
          fdb_send: sending(() => 'no such address', words),
        });
        const result = await send(scripted);
        expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
        expect(result.doubtfulBounces).toHaveLength(4);
        expect(limitsOf(scripted)).toEqual(['1']);
        expect(problems(scripted)).toContainEqual(
          expect.objectContaining({
            message: 'Sending mail stopped',
            fields: expect.objectContaining({ failure: 'addresses-refused' }) as unknown,
          }),
        );
      }
    },
  );

  it.each(AT_THE_END)('ends the send when a letter has no result, with "%s"', async (words) => {
    const scripted = withFirstLetters(25, {
      fdb_send: nth((at) => (at > 13 ? { ok: false, reason: words } : 'taken')),
    });
    const { waiting } = await recordOf(scripted);
    const result = await send(scripted);
    expect(result.sent).toHaveLength(13);
    expect(result.stopped).toBeDefined();
    expect(result).not.toMatchObject({ stopped: 'addresses-refused' });
    expect(limitsOf(scripted)).toEqual(['1', '10']);
    expect((await recordOf(scripted)).waiting).toEqual(waiting.slice(13));
  });

  it('is no reason to go on when the last letter is one that was refused before', async () => {
    // Its second refusal could not be saved, or it went.
    const [words] = AT_THE_END;
    const scripted = withFirstLetters(25, {
      fdb_send: sending(
        ({ followUp }) =>
          followUp === 'answer-wants_id' ? { ok: false, reason: 'It failed: marker' } : 'taken',
        words,
      ),
    });
    refusedBefore(scripted, ['req-55598c7a']);
    expect(await send(scripted)).toMatchObject({ stoppedAt: { ref: 'req-55598c7a' } });
    expect(limitsOf(scripted)).toEqual(['1']);
  });
});

describe('[failure-contract] a mail server that refuses the address of one letter after another', () => {
  const REASON = 'the mail server refuses the address of one letter after another';
  /** The mail server refuses the letters with these numbers, as if the address did not exist. */
  const refusing = (isRefused: (at: number) => boolean): Answers =>
    nth((at) => (isRefused(at) ? 'no such address' : 'taken'));
  const limits = (scripted: ScriptedUpstream): (string | undefined)[] =>
    sends(scripted).map(({ limit }) => limit);

  it('gets one first letter, and no more when it takes none', async () => {
    const scripted = withFirstLetters(25, { fdb_send: refusing(() => true) });
    const { waiting } = await recordOf(scripted);
    const lost = waiting.slice(0, 4).map(idOf);
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: lost,
      doubtfulBounces: lost,
      refused: [],
      heldForConsent: 0,
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
    expect(limits(scripted)).toEqual(['1']);
    expect((await recordOf(scripted)).waiting).toEqual(waiting.slice(4));
    expect(problems(scripted)).toEqual([
      {
        level: 'warn',
        message: 'Sending mail stopped',
        fields: { failure: 'addresses-refused', reason: REASON, problemCode: 'MAILBOX-07' },
      },
      {
        level: 'warn',
        message: 'The mail server did not take every letter',
        fields: { sent: 0, bounced: 4, doubtful: 4, refused: 0 },
      },
    ]);
  });

  it('is told also when no letter is left, or the limit is reached', async () => {
    for (const [letters, limit] of [
      [1, undefined],
      [5, 1],
    ] as const) {
      const scripted = withFirstLetters(letters, { fdb_send: refusing(() => true) });
      scripted.edit((state) => {
        state.mail = [];
      });
      const options = limit === undefined ? {} : { limit };
      expect(await send(scripted, options)).toMatchObject({
        bounced: [{}],
        doubtfulBounces: [{}],
        stopped: 'addresses-refused',
      });
      expect(limits(scripted)).toEqual(['1']);
    }
  });

  it('that turns in the middle gets no further batch', async () => {
    const scripted = withFirstLetters(25, { fdb_send: refusing((at) => at > 7) });
    const { waiting } = await recordOf(scripted);
    expect(await send(scripted)).toMatchObject({
      sent: waiting.slice(0, 7).map(idOf),
      bounced: waiting.slice(7, 14).map(idOf),
      doubtfulBounces: waiting.slice(7, 14).map(idOf),
      stopped: 'addresses-refused',
      mayHaveGone: 'none',
    });
    expect(limits(scripted)).toEqual(['1', '10']);
  });

  it('gets one letter after a batch that ended with a missing address, and then goes on', async () => {
    const scripted = withFirstLetters(25, { fdb_send: refusing((at) => at === 14) });
    const result = await send(scripted);
    expect(result).toMatchObject({ bounced: [{}], doubtfulBounces: [], mayHaveGone: 'none' });
    expect(result).not.toHaveProperty('stopped');
    expect(result.sent).toHaveLength(27);
    expect(limits(scripted)).toEqual(['1', '10', '1', '10', '3']);
  });

  it('gets no more after two in a row, the second in a call of its own', async () => {
    const scripted = withFirstLetters(25, { fdb_send: refusing((at) => at >= 14) });
    const { waiting } = await recordOf(scripted);
    expect(await send(scripted)).toMatchObject({
      doubtfulBounces: waiting.slice(13, 15).map(idOf),
      stopped: 'addresses-refused',
    });
    expect(limits(scripted)).toEqual(['1', '10', '1']);
  });

  it('goes on when it takes letters again within a batch, and names the ones in doubt', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: refusing((at) => at === 6 || at === 9 || at === 10),
    });
    const { waiting } = await recordOf(scripted);
    const result = await send(scripted);
    expect(result.bounced).toEqual(
      [waiting[5], waiting[8], waiting[9]].map((each) => each && idOf(each)),
    );
    expect(result.doubtfulBounces).toEqual(waiting.slice(8, 10).map(idOf));
    expect(result).not.toHaveProperty('stopped');
    expect(limits(scripted)).toEqual(['1', '10', '10', '4']);
  });

  it('counts an address once, although two requests have it', async () => {
    const scripted = withFirstLetters(25, { fdb_send: refusing((at) => at === 13 || at === 14) });
    const [last, dead] = (await recordOf(scripted)).waiting.slice(12, 14);
    scripted.edit(({ brokers, requests }) => {
      const brokerOf = (ref = ''): Record<string, unknown> =>
        brokers[String(requests[ref]?.['broker'])] ?? {};
      Object.assign(brokerOf(last?.ref), { email: brokerOf(dead?.ref)['email'] });
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ bounced: [{}, {}], doubtfulBounces: [] });
    expect(result).not.toHaveProperty('stopped');
    expect(limits(scripted)).toEqual(['1', '10', '1', '10', '3']);
  });

  it('gets no more either when it only refuses an answer for its text again in between', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: sending(({ followUp }) =>
        followUp === undefined
          ? 'no such address'
          : followUp === 'answer-wants_id'
            ? 'not now'
            : 'taken',
      ),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({
      sent: [{}, {}],
      bounced: [{}, {}],
      doubtfulBounces: [{}, {}],
      refused: [{ followUp: 'answer-wants_id' }],
      stopped: 'addresses-refused',
    });
    expect(limits(scripted)).toEqual(['1', '1']);
  });

  it('names along with a letter in doubt what else waited for its request', async () => {
    const scripted = withFirstLetters(25, { fdb_send: refusing(() => true) });
    scripted.edit((state) => {
      state.mail = [{ ...state.mail[0], ref: 'req-00000018', label: 'answer-other' }];
    });
    const { bounced, doubtfulBounces } = await send(scripted);
    expect(bounced).toContainEqual({ ref: 'req-00000018' });
    expect(bounced).toHaveLength(3);
    expect(doubtfulBounces).toEqual(bounced);
  });

  it('is told also when upstream is cut off after the last letter had its result', async () => {
    for (const letters of [1, 25]) {
      const scripted = withFirstLetters(letters, {
        fdb_send: async (args, self) => {
          await sending(() => 'no such address')(args, self);
          return cutOff();
        },
      });
      const result = await send(scripted);
      expect(result).toMatchObject({ stopped: 'addresses-refused', mayHaveGone: 'none' });
      expect(result.doubtfulBounces).toHaveLength(4);
      expect(problems(scripted)).toContainEqual({
        level: 'warn',
        message: 'Sending mail stopped',
        fields: { failure: 'addresses-refused', reason: REASON, problemCode: 'MAILBOX-07' },
      });
    }
  });

  it('leaves the letters in doubt also when something else ends the send', async () => {
    const scripted = withFirstLetters(3, {
      fdb_send: nth((at) => (at < 3 ? 'no such address' : cutOff())),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'one' });
    expect(result.bounced).toHaveLength(2);
    expect(result.doubtfulBounces).toEqual(result.bounced);
  });
});

/** The mail server took this many letters, and then upstream says this. */
const after = (count: number, what: () => ToolResult): Answers =>
  nth((at) => (at > count ? what() : 'taken'));
const cutOff = (): never => {
  throw new UpstreamMcpError('timeout', 'Upstream did not finish fdb_send within 1 ms');
};

describe('[failure-contract] a send that fails or is cut off', () => {
  it.each([
    ['server-unreachable', 'one', true, 'It failed: Connection unexpectedly closed: marker'],
    ['sending-limit', 'none', true, 'Your email provider stopped sending: marker'],
    ['wrong-password', 'none', false, "It failed: (535, b'marker')"],
    ['bad-certificate', 'none', false, 'Could not verify the mail server certificate. marker'],
    ['busy', 'none', false, 'Another run of this tool is still working (marker).'],
    ['disk-full', 'one', true, "It failed: [Errno 28] No space left on device: '/marker'"],
    ['interrupted', 'one', true, 'It failed: marker'],
  ] as const)(
    'ends with %s, and nothing is sent again',
    async (stopped, mayHaveGone, isAtLetter, reason) => {
      // It gets there in the third call, after two letters of it.
      const went = 16;
      const scripted = withFirstLetters(25, {
        fdb_send: after(went, () => ({ ok: false, reason })),
      });
      const { waiting } = await recordOf(scripted);
      const result = await send(scripted);
      expect(result).toEqual({
        sent: waiting.slice(0, went).map(idOf),
        bounced: [],
        doubtfulBounces: [],
        refused: [],
        heldForConsent: 0,
        stopped,
        mayHaveGone,
        // The one it was at. The next send begins with it.
        ...(isAtLetter ? { stoppedAt: idOf(waiting[went] ?? { ref: asRequestRef('none') }) } : {}),
      });
      expect(sends(scripted)).toHaveLength(3);
      expect((await recordOf(scripted)).waiting).toEqual(waiting.slice(went));
      expect(problems(scripted)).toMatchObject([
        { level: 'warn', message: 'Sending mail stopped', fields: { failure: stopped } },
      ]);
      expect(scripted.logger.contains('marker')).toBe(false);
      expect(JSON.stringify(result)).not.toContain('marker');
    },
  );

  it.each([
    'Your email provider stopped sending: it limits how many emails you may send, and said "marker".',
    "That did not work: (502, b'marker')",
    "That did not work: [Errno 28] No space left on device: '/marker'",
    // Here it is not known what upstream could not do.
    'marker',
  ])(
    'says that one letter may have gone when upstream counts more than it recorded, and ends with "%s"',
    async (words) => {
      for (const went of [0, 14, 16]) {
        const inThisCall = went === 16 ? 2 : 0;
        const reason = `${String(inThisCall + 1)} recorded before stopping. ${words}`;
        const scripted = withFirstLetters(25, {
          fdb_send: after(went, () => ({ ok: false, reason })),
        });
        const { waiting } = await recordOf(scripted);
        const result = await send(scripted);
        expect(result).toMatchObject({
          sent: waiting.slice(0, went).map(idOf),
          stopped: 'disk-full',
          mayHaveGone: 'one',
          stoppedAt: idOf(waiting[went] ?? { ref: asRequestRef('none') }),
        });
        expect(problems(scripted)).toMatchObject([
          { message: 'Sending mail stopped', fields: { failure: 'disk-full' } },
        ]);
        expect(scripted.logger.contains('marker')).toBe(false);
      }
    },
  );

  it('does not trust a failure that says nothing of the letters that the record has', async () => {
    const reason = '1 recorded before stopping. Your email provider stopped sending: marker';
    const scripted = withFirstLetters(3, { fdb_send: after(2, () => ({ ok: false, reason })) });
    expect(await send(scripted)).toMatchObject({
      sent: [{}, {}],
      stopped: 'sending-limit',
      mayHaveGone: 'one',
    });
  });

  it('names the letter that still waits, not one that a bounce took off the queue', async () => {
    const ref = 'req-55598c7a';
    /** An answer and a reminder to one broker, a reminder to another, and then two first letters. */
    const cutOffAt = async (letter: 2 | 3): Promise<SendResult> => {
      const scripted = withFirstLetters(4, {
        fdb_send: nth((at) => (at === 1 ? 'no such address' : at < letter ? 'taken' : cutOff())),
      });
      scripted.edit((state) => {
        const [mail] = state.mail;
        state.mail = [
          { ...mail, ref, label: 'answer-wants_id' },
          { ...mail, ref, label: 'reminder' },
          { ...mail, ref: 'req-3c050abf', label: 'reminder' },
        ];
      });
      return send(scripted);
    };
    const bounced = [
      { ref, followUp: 'answer-wants_id' },
      { ref, followUp: 'reminder' },
    ];
    const other = { ref: 'req-3c050abf', followUp: 'reminder' };
    // Upstream passed over the reminder of the first broker, so that one is in no doubt.
    expect(await cutOffAt(2)).toMatchObject({
      sent: [],
      bounced,
      mayHaveGone: 'one',
      stoppedAt: other,
    });
    const result = await cutOffAt(3);
    expect(result).toMatchObject({
      sent: [other],
      bounced,
      mayHaveGone: 'one',
      stoppedAt: { ref: 'req-c6348835' },
    });
    expect(result.stoppedAt).not.toHaveProperty('followUp');
  });

  it('goes on when the last of a batch is a reminder that waited beside a bounce', async () => {
    const ref = asRequestRef('req-55598c7a');
    const scripted = withFirstLetters(4, {
      fdb_send: sending(
        ({ followUp }) => (followUp === undefined ? 'taken' : 'no such address'),
        "That did not work: (451, b'4.3.0 marker')",
      ),
    });
    scripted.edit((state) => {
      state.mail = ['answer-wants_id', 'reminder'].map((label) => ({
        ...state.mail[0],
        ref,
        label,
      }));
      // So both go after the first letter of the first batch.
      Object.assign(state.requests[ref] ?? {}, { send_refused: true });
    });
    const result = await send(scripted);
    expect(result).toMatchObject({
      bounced: [
        { ref, followUp: 'answer-wants_id' },
        { ref, followUp: 'reminder' },
      ],
      mayHaveGone: 'none',
    });
    expect(result.sent).toHaveLength(4);
    expect(result).not.toHaveProperty('stopped');
  });

  it('counts an answer as sent that went before another letter of its request bounced', async () => {
    const ref = asRequestRef('req-55598c7a');
    const scripted = withFirstLetters(1, {
      fdb_send: sending(({ followUp }) => (followUp === 'reminder' ? 'no such address' : 'taken')),
    });
    scripted.edit((state) => {
      state.mail = ['answer-wants_id', 'reminder'].map((label) => ({
        ...state.mail[0],
        ref,
        label,
      }));
    });
    expect(await send(scripted)).toMatchObject({
      sent: [{ ref, followUp: 'answer-wants_id' }, { ref: 'req-c6348835' }],
      bounced: [{ ref, followUp: 'reminder' }],
      mayHaveGone: 'none',
    });
  });

  it.each([
    ['goes on to the next batch', 4],
    ['is done', 1],
  ])(
    'puts nothing in doubt when all that is left of the batch waited beside a bounce, and %s',
    async (_what, firstLetters) => {
      const last = asRequestRef('req-c6348835');
      const scripted = withFirstLetters(firstLetters, {
        fdb_send: sending(
          ({ followUp }) => (followUp === 'answer-other' ? 'no such address' : 'taken'),
          "That did not work: (451, b'4.3.0 marker')",
        ),
      });
      // The first letter of this request is the only one of the first batch, and its answer bounces.
      scripted.edit(({ mail }) => mail.push({ ...mail[0], ref: last, label: 'answer-other' }));
      const result = await send(scripted);
      expect(result).toMatchObject({
        bounced: [{ ref: last, followUp: 'answer-other' }, { ref: last }],
        mayHaveGone: 'none',
      });
      expect(result).not.toHaveProperty('stopped');
      expect(result.sent).toHaveLength(2 + firstLetters);
      expect((await recordOf(scripted)).waiting).toEqual([]);
    },
  );

  it('knows that upstream did not come to a letter after the one that it was at', async () => {
    const [ref, other] = ['req-55598c7a', 'req-3c050abf'];
    const cutOffAtSecond = async (words?: string): Promise<SendResult> => {
      const scripted = withFirstLetters(1, {
        ...(words === undefined ? {} : { fdb_status: answers({ by_state: { [words]: 1 } }) }),
        fdb_send: nth((at) => (at === 1 ? 'no such address' : cutOff())),
      });
      scripted.edit((state) => {
        const [mail] = state.mail;
        state.mail = [
          { ...mail, ref, label: 'answer-wants_id' },
          { ...mail, ref: other, label: 'reminder' },
          { ...mail, ref, label: 'reminder' },
        ];
      });
      return send(scripted);
    };
    const stoppedAt = { ref: other, followUp: 'reminder' };
    expect(await cutOffAtSecond()).toMatchObject({ mayHaveGone: 'one', stoppedAt });
    // It can have passed over that one.
    const result = await cutOffAtSecond('outside current regional coverage, no further requests');
    expect(result).toMatchObject({ mayHaveGone: 'one' });
    expect(result).not.toHaveProperty('stoppedAt');
  });

  it('has no letter in doubt when a limit ends the send after a bounce, and names the next one that waits', async () => {
    const ref = 'req-55598c7a';
    const scripted = withFirstLetters(2, {
      fdb_send: nth((at) =>
        at === 1
          ? 'no such address'
          : { ok: false, reason: 'Your email provider stopped sending: marker' },
      ),
    });
    scripted.edit((state) => {
      state.mail = ['answer-wants_id', 'reminder'].map((label) => ({
        ...state.mail[0],
        ref,
        label,
      }));
    });
    const [next] = (await recordOf(scripted)).waiting.filter(
      ({ followUp }) => followUp === undefined,
    );
    expect(await send(scripted)).toMatchObject({
      sent: [],
      bounced: [
        { ref, followUp: 'answer-wants_id' },
        { ref, followUp: 'reminder' },
      ],
      stopped: 'sending-limit',
      stoppedAt: { ref: next?.ref },
      mayHaveGone: 'none',
    });
  });

  it('names the letter whose address the mail server cannot take, wherever it is in the queue', async () => {
    const reason =
      'It failed: One or more source or delivery addresses require internationalized email support';
    const scripted = withFirstLetters(4, { fdb_send: says(reason) });
    const stopped = 'address-not-supported';
    // It can be the address that the letters go from.
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      stopped,
      mayHaveGone: 'none',
    });
    scripted.edit(({ requests, brokers }) => {
      const broker = brokers[String(requests['req-00000002']?.['broker'])] ?? {};
      Object.assign(broker, { email: 'privacy@bücher.example.org' });
    });
    // It is not in this call.
    expect(await send(scripted)).not.toHaveProperty('stoppedAt');
    // In the next one, it is the second of three.
    const later = withFirstLetters(4, { fdb_send: after(4, () => ({ ok: false, reason })) });
    later.edit(({ requests, brokers }) => {
      const broker = brokers[String(requests['req-00000002']?.['broker'])] ?? {};
      Object.assign(broker, { email: 'privacy@bücher.example.org' });
    });
    expect(await send(later)).toMatchObject({ stopped, stoppedAt: { ref: 'req-00000002' } });
  });

  it('does not name a letter while upstream keeps some back that the record shows as waiting', async () => {
    const scripted = withFirstLetters(3, {
      fdb_status: () => ({
        ok: true,
        value: { by_state: { 'outside current regional coverage, no further requests': 1 } },
      }),
      fdb_send: after(1, () => ({ ok: false, reason: 'It failed: Server not connected' })),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'server-unreachable', mayHaveGone: 'one' });
    expect(result).not.toHaveProperty('stoppedAt');
  });

  it('tells after a cut-off what went, from the record', async () => {
    const scripted = withFirstLetters(25, { fdb_send: after(14, cutOff) });
    const { waiting } = await recordOf(scripted);
    expect(await send(scripted)).toMatchObject({
      sent: waiting.slice(0, 14).map(idOf),
      stopped: 'interrupted',
      mayHaveGone: 'one',
      stoppedAt: idOf(waiting[14] ?? { ref: asRequestRef('none') }),
    });
    expect(sends(scripted)).toHaveLength(3);
    expect(problems(scripted)).toMatchObject([
      { message: 'Upstream job failed', fields: { failure: 'timeout' } },
    ]);
  });

  it('does not say that one may have gone when all went before the cut-off', async () => {
    const scripted = withFirstLetters(1, {
      fdb_send: async (args, self) => {
        await sending()(args, self);
        return cutOff();
      },
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(4);
    expect(result).not.toHaveProperty('stopped');
    expect(result).not.toHaveProperty('stoppedAt');
  });

  it('says that it stopped when only this batch went before the cut-off', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: async (args, self) => {
        await sending()(args, self);
        return cutOff();
      },
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(4);
    expect(result).not.toHaveProperty('stoppedAt');
    expect(sends(scripted)).toHaveLength(1);
  });

  it.each(['is damaged', 'is gone'])(
    'says that any may have gone when the record %s since, and says it only once in the log',
    async (what) => {
      for (const answer of [cutOff, () => ({ ok: true, value: {} }) as const]) {
        const scripted = withFirstLetters(3, {
          fdb_send: (_args, self) => {
            if (what === 'is gone') self.removeRecord();
            else writeFileSync(join(self.home, 'state.json'), '{"marker":');
            return answer();
          },
        });
        expect(await send(scripted)).toEqual({
          sent: [],
          bounced: [],
          doubtfulBounces: [],
          refused: [],
          heldForConsent: 0,
          stopped: 'interrupted',
          mayHaveGone: 'any',
        });
        expect(sends(scripted)).toHaveLength(1);
        // The cut-off is another failure, with an entry of its own.
        expect(
          problems(scripted).filter((entry) => JSON.stringify(entry).includes('unreadable-record')),
        ).toHaveLength(1);
        expect(problems(scripted)).toHaveLength(answer === cutOff ? 2 : 1);
        expect(scripted.logger.contains('marker')).toBe(false);
      }
    },
  );

  it('says that any may have gone when the history has no known line about a letter that is gone', async () => {
    const scripted = withFirstLetters(3, {
      fdb_send: async (args, self) => {
        const answer = await sending()(args, self);
        self.edit(({ requests }) => {
          const log = requests['req-00000002']?.['log'] as string[];
          log.splice(-1, 1, '2026-12-29  Posted. Marker.');
        });
        return answer;
      },
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'any' });
    expect([...result.sent, ...result.bounced, ...result.refused]).not.toContainEqual({
      ref: 'req-00000002',
    });
    expect(sends(scripted)).toHaveLength(2);
  });

  it('throws nothing once a letter was tried, whatever happens, and logs the kind of the error', async () => {
    const scripted = withFirstLetters(3, {
      fdb_send: () => {
        throw new TypeError('marker');
      },
    });
    expect(await send(scripted)).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'one' });
    expect(problems(scripted)).toEqual([
      {
        level: 'warn',
        message: 'Sending mail stopped',
        fields: { failure: 'error', error: 'TypeError' },
      },
    ]);
  });

  it('gives the two failures of the first call that are about the folder as results', async () => {
    for (const [stopped, reason] of [
      ['busy', 'Another run of this tool is still working (marker).'],
      ['disk-full', "It failed: [Errno 28] No space left on device: '/marker'"],
    ] as const) {
      const scripted = withFirstLetters(3, { fdb_status: says(reason) });
      expect(await send(scripted)).toMatchObject({ stopped, mayHaveGone: 'none' });
      expect(sends(scripted)).toEqual([]);
      expect(problems(scripted)).toMatchObject([{ fields: { failure: stopped } }]);
      expect(scripted.logger.contains('marker')).toBe(false);
    }
  });

  it('throws all else that goes wrong before a letter was tried, for the caller to log', async () => {
    const scripted = withFirstLetters(3, { fdb_status: says('It failed: marker') });
    const error = await failureOf(send(scripted));
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ problem: 'not-finished' });
    expect(String(error)).not.toContain('marker');
    expect(sends(scripted)).toEqual([]);
    // By the client. The caller gets the error, and adds nothing here.
    expect(problems(scripted)).toMatchObject([{ message: 'Upstream job failed' }]);
  });

  it('gives a result when it is told to stop during the first call', async () => {
    const controller = new AbortController();
    const scripted = withFirstLetters(3, {
      fdb_status: () => {
        controller.abort();
        throw new UpstreamMcpError('cancelled', 'Upstream was told to stop');
      },
    });
    expect(await send(scripted, {}, heldUntil(controller.signal))).toMatchObject({
      stopped: 'interrupted',
      mayHaveGone: 'none',
    });
  });
});

describe('[failure-contract] room for the record', () => {
  const ROOM = '.unlisted-room-2';

  it('is made sure of before each call, and nothing is left of that', async () => {
    const seen: string[][] = [];
    const scripted = withFirstLetters(25, {
      fdb_send: (args, self) => {
        seen.push(readdirSync(self.home));
        return sending()(args, self);
      },
    });
    // One can be left of an app that was killed.
    writeFileSync(join(scripted.home, ROOM), 'left over');
    expect((await send(scripted)).sent).toHaveLength(28);
    expect(seen).toEqual(Array.from({ length: 4 }, () => ['state.json']));
    expect(readdirSync(scripted.home)).toEqual(['state.json']);
  });

  it('that is not there stops the send before the mail server is asked', async () => {
    const scripted = withFirstLetters(3);
    // The system refuses to write there, as it does on a full disk.
    mkdirSync(join(scripted.home, ROOM));
    const { fingerprint } = await recordOf(scripted);
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      stopped: 'disk-full',
      mayHaveGone: 'none',
    });
    expect(scripted.mailCheck.asked).toEqual([]);
    expect(sends(scripted)).toEqual([]);
    expect((await recordOf(scripted)).fingerprint).toBe(fingerprint);
    expect(problems(scripted)).toMatchObject([
      { level: 'warn', message: 'Sending mail stopped', fields: { failure: 'disk-full' } },
    ]);
    expect(JSON.stringify(problems(scripted))).toMatch(/"code":"E/);
    expect(scripted.logger.contains(scripted.home)).toBe(false);
  });

  it('is looked for again between two batches', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: async (args, self) => {
        const answer = await sending()(args, self);
        rmSync(join(self.home, ROOM), { recursive: true, force: true });
        mkdirSync(join(self.home, ROOM));
        return answer;
      },
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ stopped: 'disk-full', mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(4);
    expect(sends(scripted)).toHaveLength(1);
  });
});

describe('[isolation-rule-6] secrets and letters', () => {
  it('are in no log entry and no result, whether it works or not', async () => {
    const quoted = `${MARKER_PASSWORD} marker@example.org`;
    for (const reason of [
      `It failed: (535, b'${quoted}')`,
      `It failed: ${quoted}`,
      `1 sent and recorded, then it stopped: That did not work: ${quoted}`,
      `Your mail server refused 3 letters in a row, the last with "${quoted}".`,
    ]) {
      const scripted = withFirstLetters(3, { fdb_send: after(1, () => ({ ok: false, reason })) });
      scripted.edit((state) => {
        for (const letter of [...Object.values(state.requests), ...state.mail]) {
          if ('body' in letter) letter['body'] = `marker of a letter ${String(letter['body'])}`;
        }
      });
      const result = await send(scripted);
      expect(JSON.stringify(result)).not.toContain('marker');
      expect(problems(scripted)).toHaveLength(1);
      expect(scripted.logger.contains('marker')).toBe(false);
      expect(JSON.stringify(scripted.calls)).not.toContain('marker');
    }
  });
});
