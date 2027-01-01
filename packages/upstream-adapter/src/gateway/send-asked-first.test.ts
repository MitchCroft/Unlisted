import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  UpstreamError,
  type MailCheckAnswer,
  type SendOptions,
  type SendResult,
} from '@unlisted/core';
import { EVERY_BROKER, HELD, heldUntil } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { MAILBOX, MARKER_PASSWORD } from './every-method.test-helper.js';
import { answers, failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';
import { recordOf, sending, writeFirstLetters } from './send-scripted.test-helper.js';

// What a send does with what the mail server says before the first letter. What the server is asked and
// what its answer means is in ../mail-check.

function withFirstLetters(count: number, server?: Parameters<typeof sending>[0]): ScriptedUpstream {
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_status: answers({ by_state: {} }),
    fdb_send: sending(server),
  });
  writeFirstLetters(scripted, count);
  return scripted;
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

const stopped = (
  problem: Extract<MailCheckAnswer, { outcome: 'stopped' }>['problem'],
  more: Partial<Extract<MailCheckAnswer, { outcome: 'stopped' }>> = {},
): MailCheckAnswer => ({
  outcome: 'stopped',
  problem,
  reason: 'made-up reason',
  refused: [],
  leftOut: 0,
  ...more,
});
const tools = ({ calls }: ScriptedUpstream): string[] => calls.map(([tool]) => tool);
const NOTHING_WENT = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
  mayHaveGone: 'none',
} as const;

describe('[failure-contract] a mail server that is asked before the first letter', () => {
  it('is asked once in a send, about the person and every company in the order that letters go', async () => {
    const scripted = withFirstLetters(25);
    const { waiting } = await recordOf(scripted);
    // More than one call of upstream, and about more letters than may go now.
    expect((await send(scripted, { limit: 24 })).sent).toHaveLength(27);
    expect(scripted.mailCheck.asked).toEqual([
      { from: 'tester@example.org', to: waiting.map(({ to }) => to) },
    ]);
    // Follow-ups go first.
    expect(waiting[0]).toHaveProperty('followUp');
    // The next send asks again: the answer can be another one by then.
    await send(scripted);
    expect(scripted.mailCheck.asked).toHaveLength(2);
  });

  it('is not asked about a letter that upstream leaves to the person', async () => {
    const scripted = withFirstLetters(3);
    scripted.edit(({ brokers }) => {
      Object.assign(brokers['me-copy-1'] ?? {}, { unseen: true });
    });
    await send(scripted);
    const [question] = scripted.mailCheck.asked;
    expect(question?.to).toHaveLength(5);
    expect(question?.to).not.toContain('privacy@copy-1.example.org');
  });

  it.each([
    'sender-refused',
    'addresses-refused',
    'sender-not-checked',
    'refused-for-now',
    'sending-limit',
    'wrong-password',
    'server-unreachable',
    'bad-certificate',
  ] as const)(
    'ends the send with %s before anything went, and every letter waits',
    async (problem) => {
      const scripted = withFirstLetters(3, () => 'no such address');
      const before = await recordOf(scripted);
      scripted.mailCheck.answer = stopped(problem, { code: 553 });
      expect(await send(scripted)).toEqual({ ...NOTHING_WENT, stopped: problem });
      expect(tools(scripted)).toEqual(['fdb_status']);
      expect(await recordOf(scripted)).toEqual(before);
      const [entry, ...others] = scripted.logger.entries.filter(({ level }) => level !== 'info');
      expect(others).toEqual([]);
      expect(entry).toMatchObject({
        message: 'Sending mail stopped',
        fields: {
          failure: problem,
          reason: 'made-up reason',
          code: 553,
          problemCode: expect.stringMatching(/^MAILBOX-\d\d$/) as unknown,
        },
      });

      // It is well again, and nothing was lost.
      scripted.mailCheck.answer = { outcome: 'taken', refused: [], leftOut: 0 };
      const well = withFirstLetters(3);
      expect((await send(well)).sent).toHaveLength(6);
    },
  );

  it('names every letter to an address that it refused', async () => {
    const scripted = withFirstLetters(3);
    // Letter case makes no other address, neither here nor for the mail server.
    scripted.edit(({ brokers }) => {
      for (const broker of Object.values(brokers)) {
        if (broker['email'] === 'privacy@copy-1.example.org') {
          broker['email'] = 'Privacy@Copy-2.example.org';
        }
      }
    });
    const { waiting } = await recordOf(scripted);
    const [first] = waiting;
    if (first === undefined) throw new Error('Expected a letter');
    const refused = [first.to, 'privacy@COPY-2.example.org'];
    const names = [first.to, 'privacy@copy-2.example.org', 'Privacy@Copy-2.example.org'];
    const those = waiting.filter(({ to }) => names.includes(to));
    expect(new Set(those.map(({ to }) => to))).toEqual(new Set(names));
    for (const problem of ['addresses-refused', 'sender-refused'] as const) {
      scripted.mailCheck.answer = stopped(problem, { refused });
      expect(await send(scripted)).toEqual({
        ...NOTHING_WENT,
        stopped: problem,
        refusedWhenAsked: those.map(({ ref, followUp }) => ({
          ref,
          ...(followUp === undefined ? {} : { followUp }),
        })),
      });
    }
    // Neither the log nor an error names a company.
    expect(scripted.logger.contains('example.org')).toBe(false);
  });

  describe('names an address that it refused before it took another one', () => {
    const LETTERS = 6;
    async function asked(server?: Parameters<typeof sending>[0]) {
      const scripted = withFirstLetters(LETTERS, server);
      const { waiting } = await recordOf(scripted);
      // Only first letters, each to a company of its own.
      const first = waiting.filter(({ followUp }) => followUp === undefined);
      scripted.edit((state) => {
        state.mail = [];
      });
      const dead = first.slice(0, 4).map(({ to }) => to);
      scripted.mailCheck.answer = { outcome: 'taken', refused: dead, leftOut: 0 };
      return { scripted, dead, ids: first.map(({ ref }) => ({ ref })) };
    }

    it('as long as its letter waits, and not one that the send came to', async () => {
      const { scripted, ids } = await asked(() => 'no such address');
      expect(await send(scripted)).toEqual({
        ...NOTHING_WENT,
        bounced: ids.slice(0, 1),
        doubtfulBounces: ids.slice(0, 1),
        refusedWhenAsked: ids.slice(1, 4),
        stopped: 'addresses-refused',
      });
      // A number, and no address.
      expect(scripted.logger.entries).toContainEqual({
        level: 'info',
        message: 'The mail server refused addresses when it was asked before sending',
        fields: { refused: 4 },
      });
      expect(scripted.logger.contains('example.org')).toBe(false);
    });

    it('but none that it takes, or keeps waiting, by the time its letter goes', async () => {
      const { scripted, dead, ids } = await asked(({ to }) =>
        to === dead[1] ? 'not now' : 'taken',
      );
      const result = await send(scripted);
      expect(result).toMatchObject({ refused: [ids[1]] });
      expect(result.sent).toHaveLength(LETTERS - 1);
      expect(result).not.toHaveProperty('refusedWhenAsked');
    });

    it('but not the one that it was at when the send was cut off', async () => {
      const { scripted, ids } = await asked(() => {
        throw new UpstreamError('not-finished', 'made-up reason');
      });
      expect(await send(scripted)).toMatchObject({
        mayHaveGone: 'one',
        stoppedAt: ids[0],
        refusedWhenAsked: ids.slice(1, 4),
      });
    });
  });

  it('is not asked when the person sends all the same, and the rules after the first letter still hold', async () => {
    const scripted = withFirstLetters(25, () => 'no such address');
    scripted.mailCheck.answer = stopped('addresses-refused');
    expect(await send(scripted, { sendAllTheSame: true })).toMatchObject({
      bounced: [{}, {}, {}, {}],
      stopped: 'addresses-refused',
    });
    expect(scripted.mailCheck.asked).toEqual([]);
    expect(tools(scripted)).toEqual(['fdb_status', 'fdb_send']);
  });
});

describe('[consent-send-queue] nobody is named to a mail server', () => {
  it('without the consent', async () => {
    const scripted = withFirstLetters(3);
    await send(scripted, { acceptFirstLetterWarning: false, chosen: EVERY_BROKER });
    expect(scripted.mailCheck.asked).toEqual([]);
  });

  it('when a letter is not the one that was agreed to', async () => {
    const scripted = withFirstLetters(3);
    const { waiting } = await recordOf(scripted);
    expect(await send(scripted, { approved: waiting.slice(1) })).toMatchObject({
      stopped: 'letters-changed',
    });
    expect(scripted.mailCheck.asked).toEqual([]);
  });

  it('when nothing waits', async () => {
    const scripted = withFirstLetters(1);
    scripted.edit((state) => {
      state.mail = [];
      delete state.requests['req-c6348835'];
    });
    await send(scripted);
    expect(scripted.mailCheck.asked).toEqual([]);
  });

  it('when only letters wait that upstream leaves to the person', async () => {
    const scripted = withFirstLetters(1);
    scripted.edit((state) => {
      state.mail = [];
      const broker = state.brokers[String(state.requests['req-c6348835']?.['broker'])];
      Object.assign(broker ?? {}, { unseen: true });
    });
    await send(scripted);
    expect(scripted.mailCheck.asked).toEqual([]);
  });
});

describe('[job-cycle] a send that ends while the mail server is asked', () => {
  it('sends nothing when it is told to stop', async () => {
    const scripted = withFirstLetters(3);
    const controller = new AbortController();
    scripted.mailCheck.whileAsked = () => {
      controller.abort();
    };
    expect(await send(scripted, {}, heldUntil(controller.signal))).toEqual({
      ...NOTHING_WENT,
      stopped: 'interrupted',
    });
    expect(tools(scripted)).toEqual(['fdb_status']);
  });

  it('sends nothing when there is no room for the record any more by then', async () => {
    const scripted = withFirstLetters(3);
    scripted.mailCheck.whileAsked = () => {
      // The system refuses to write there, as it does on a full disk.
      mkdirSync(join(scripted.home, '.unlisted-room-2'));
    };
    expect(await send(scripted)).toEqual({ ...NOTHING_WENT, stopped: 'disk-full' });
    expect(tools(scripted)).toEqual(['fdb_status']);
  });

  it('fails when the check could not run, and says why', async () => {
    const scripted = withFirstLetters(3);
    const problem = new UpstreamError('no-sandbox', 'made-up reason', 'JOB-01');
    scripted.mailCheck.whileAsked = () => {
      throw problem;
    };
    expect(await failureOf(send(scripted))).toBe(problem);
    expect(tools(scripted)).toEqual(['fdb_status']);
  });
});

describe('[failure-contract] whom the mail server cannot be asked about', () => {
  const infos = ({ logger }: ScriptedUpstream): unknown[] =>
    logger.entries.filter(({ level }) => level === 'info');

  it('is said in the log, with a number and no address, and stops nothing', async () => {
    const scripted = withFirstLetters(3);
    scripted.mailCheck.answer = { outcome: 'taken', refused: [], leftOut: 2 };
    expect((await send(scripted)).sent).toHaveLength(6);
    expect(infos(scripted)).toEqual([
      {
        level: 'info',
        message: 'The mail server was not asked about every address before sending',
        fields: { leftOut: 2, reason: 'not every mail server takes their characters' },
      },
    ]);
  });

  it('is the person when their own address is such a one', async () => {
    const scripted = withFirstLetters(3);
    scripted.mailCheck.answer = { outcome: 'not-asked', reason: 'made-up reason' };
    expect((await send(scripted)).sent).toHaveLength(6);
    expect(infos(scripted)).toEqual([
      {
        level: 'info',
        message: 'The mail server was not asked before sending',
        fields: { reason: 'made-up reason' },
      },
    ]);
  });

  it('is the person when each company gets a letter from another address', async () => {
    const scripted = withFirstLetters(3);
    scripted.edit((state) => {
      Object.assign((state as unknown as { profile: object }).profile, {
        alias_domain: 'marker.example.org',
      });
    });
    expect((await send(scripted)).sent).toHaveLength(6);
    expect(scripted.mailCheck.asked).toEqual([]);
    expect(infos(scripted)).toMatchObject([
      { message: 'The mail server was not asked before sending' },
    ]);
    expect(scripted.logger.contains('marker')).toBe(false);
  });
});

describe('[isolation-rule-6] the password', () => {
  it('is in no log entry and no result of a send that the check ended', async () => {
    const scripted = withFirstLetters(3);
    scripted.mailCheck.answer = stopped('wrong-password', { code: 535 });
    const result = await send(scripted);
    expect(JSON.stringify(result)).not.toContain(MARKER_PASSWORD);
    expect(scripted.logger.contains(MARKER_PASSWORD)).toBe(false);
  });
});
