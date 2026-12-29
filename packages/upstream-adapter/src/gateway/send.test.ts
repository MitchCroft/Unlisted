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
import { HELD, heldUntil, NEVER_STOPS } from '@unlisted/testing';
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
  const options = { approved: waiting, acceptFirstLetterWarning: true, ...more };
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
  it('sends 25 first letters and 3 answers as 10, 10 and 5, with all answers in the first', async () => {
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
      refused: [],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toEqual([
      { limit: '10', accept_warning: 'yes' },
      { limit: '10', accept_warning: 'yes' },
      { limit: '5', accept_warning: 'yes' },
    ]);
    // Longer with each letter that really goes, answers included.
    expect(limits).toEqual([13, 10, 5].map((letters) => 120_000 + letters * 30_000));
    expect((await recordOf(scripted)).waiting).toEqual([]);
    expect(problems(scripted)).toEqual([]);
  });

  it('counts the first letters of all batches against the limit', async () => {
    const scripted = withFirstLetters(25);
    expect((await send(scripted, { limit: 12 })).sent).toHaveLength(15);
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['10', '2']);
  });

  it('sends no more than the limit when a letter leaves the queue without being tried', async () => {
    const scripted = withFirstLetters(25, {
      fdb_send: sending(({ ref }) => (ref === 'req-00000018' ? 'no such address' : 'taken')),
    });
    scripted.edit((state) => {
      // The answer goes in the first batch, and its first letter would be the last of all.
      state.mail.push({ ...state.mail[0], ref: 'req-00000018', label: 'answer-other' });
    });
    const result = await send(scripted, { limit: 10 });
    expect(result.sent).toHaveLength(13);
    expect(result.bounced).toHaveLength(2);
    expect(sends(scripted)).toHaveLength(1);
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
    expect(sends(scripted)).toHaveLength(1);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses a limit of %s and starts nothing', async (limit) => {
    const scripted = withFirstLetters(1);
    await expect(send(scripted, { limit })).rejects.toMatchObject({ problem: 'refused' });
    expect(scripted.jobs).toBe(0);
  });

  it('makes no call without the consent while first letters wait, although upstream would not ask', async () => {
    const scripted = withFirstLetters(25);
    scripted.edit((state) => Object.assign(state, { letters_warning_accepted: true }));
    expect(await send(scripted, { acceptFirstLetterWarning: false })).toEqual({
      sent: [],
      bounced: [],
      refused: [],
      heldForConsent: 25,
      mayHaveGone: 'none',
    });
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

    const result = await send(scripted, { acceptFirstLetterWarning: false });
    expect(result).toMatchObject({ heldForConsent: 0, mayHaveGone: 'none' });
    expect(result.sent).toEqual(waiting.filter(({ byHandOnly }) => !byHandOnly).map(idOf));
    // Without a first letter in it, the call says nothing about the consent.
    expect(sends(scripted)).toEqual([{ limit: '1' }]);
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
      expect(result.sent).toHaveLength(13);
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

  it('asks before each call whether the job is still its own, and makes none after a no', async () => {
    for (const yes of [0, 1, 2, 3]) {
      const scripted = withFirstLetters(25);
      const madeBefore: number[] = [];
      const hold = {
        stop: NEVER_STOPS,
        confirm: () => {
          madeBefore.push(scripted.calls.length);
          return Promise.resolve(madeBefore.length <= yes);
        },
      };
      const result = await send(scripted, {}, hold);
      expect(scripted.calls).toHaveLength(yes);
      expect(madeBefore).toEqual(Array.from({ length: yes + 1 }, (_, at) => at));
      expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
      expect(result).not.toHaveProperty('stoppedAt');
      expect(result.sent).toHaveLength([0, 0, 13, 23][yes] ?? -1);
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
      refused: [ids[4]],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toHaveLength(1);
    expect((await recordOf(scripted)).waiting.map(idOf)).toEqual([ids[4]]);
    expect(problems(scripted)).toEqual([
      {
        level: 'warn',
        message: 'The mail server did not take every letter',
        fields: { sent: 5, bounced: 1, refused: 1 },
      },
    ]);
  });

  it('does not try a refused first letter again, and tries a refused answer once more at most', async () => {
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
    // Every call takes all answers along, so the rest goes in one.
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['10', '15']);
    const twice = tried.filter((name, at) => tried.indexOf(name) !== at);
    expect(twice).toEqual([expect.stringContaining(answer)]);
  });

  it('names a letter as sent, and no longer as refused, when a later call took it', async () => {
    let refusals = 0;
    const scripted = withFirstLetters(12, {
      fdb_send: sending(({ followUp }) => {
        if (followUp !== 'answer-wants_id' || refusals > 0) return 'taken';
        refusals += 1;
        return 'not now';
      }),
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ refused: [], mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(15);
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
    expect(sends(scripted).map(({ limit }) => limit)).toEqual(['10', '3']);
  });

  it('ends when upstream keeps back what is left, for a reason that the record does not show', async () => {
    const scripted = withFirstLetters(1, { fdb_send: () => ({ ok: true, value: { sent: [] } }) });
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: [],
      refused: [],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(sends(scripted)).toHaveLength(1);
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
      const scripted = withFirstLetters(25, {
        fdb_send: after(14, () => ({ ok: false, reason })),
      });
      const { waiting } = await recordOf(scripted);
      const result = await send(scripted);
      expect(result).toEqual({
        sent: waiting.slice(0, 14).map(idOf),
        bounced: [],
        refused: [],
        heldForConsent: 0,
        stopped,
        mayHaveGone,
        // The one it was at. The next send begins with it.
        ...(isAtLetter ? { stoppedAt: idOf(waiting[14] ?? { ref: asRequestRef('none') }) } : {}),
      });
      expect(sends(scripted)).toHaveLength(2);
      expect((await recordOf(scripted)).waiting).toEqual(waiting.slice(14));
      expect(problems(scripted)).toMatchObject([
        { level: 'warn', message: 'Sending mail stopped', fields: { failure: stopped } },
      ]);
      expect(scripted.logger.contains('marker')).toBe(false);
      expect(JSON.stringify(result)).not.toContain('marker');
    },
  );

  it('names the letter whose address the mail server cannot take, wherever it is in the queue', async () => {
    const reason =
      'It failed: One or more source or delivery addresses require internationalized email support';
    const scripted = withFirstLetters(3, { fdb_send: says(reason) });
    const stopped = 'address-not-supported';
    // It can be the address that the letters go from.
    expect(await send(scripted)).toEqual({
      sent: [],
      bounced: [],
      refused: [],
      heldForConsent: 0,
      stopped,
      mayHaveGone: 'none',
    });
    scripted.edit(({ requests, brokers }) => {
      const broker = { ...brokers[String(requests['req-00000001']?.['broker'])] };
      brokers['me-other'] = { ...broker, email: 'privacy@bücher.example.org' };
      Object.assign(requests['req-00000001'] ?? {}, { broker: 'me-other' });
    });
    expect(await send(scripted)).toMatchObject({ stopped, stoppedAt: { ref: 'req-00000001' } });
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
    expect(sends(scripted)).toHaveLength(2);
    expect(problems(scripted)).toMatchObject([
      { message: 'Upstream job failed', fields: { failure: 'timeout' } },
    ]);
  });

  it('does not say that one may have gone when all went before the cut-off', async () => {
    const scripted = withFirstLetters(2, {
      fdb_send: async (args, self) => {
        await sending()(args, self);
        return cutOff();
      },
    });
    const result = await send(scripted);
    expect(result).toMatchObject({ mayHaveGone: 'none' });
    expect(result.sent).toHaveLength(5);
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
    expect(result.sent).toHaveLength(13);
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
    expect(sends(scripted)).toHaveLength(1);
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
    expect(seen).toEqual([['state.json'], ['state.json'], ['state.json']]);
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
      refused: [],
      heldForConsent: 0,
      stopped: 'disk-full',
      mayHaveGone: 'none',
    });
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
    expect(result.sent).toHaveLength(13);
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
