import {
  messagesCast,
  messagesSetup as world,
  type MessagesSetup as World,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { EventPayload } from '../events/events.js';
import type { Happened } from '../events/raise-events.js';
import { asJobId } from '../ids.js';
import { ChannelError, DELIVERY_PROBLEMS } from '../ports/notify-channel.js';

const { MARKER, START, ann, manager, olive, ref } = messagesCast;

const jobs = new SequentialIdGenerator();
/** Raises one event about Ann, of a job of its own. */
const raise = async ({ events }: World, kind: Happened['kind'], payload: EventPayload = {}) => {
  await events.raise(ann, asJobId(jobs.newId()), [{ kind, payload }]);
};
const overdue = { requests: [ref(1)] };
const failureOf = async ({ channels }: World, who = olive) =>
  (await channels.list(who.accountId)).channels[0]?.failure;
function signal(): { readonly given: Promise<void>; readonly give: () => void } {
  let give = (): void => undefined;
  const given = new Promise<void>((resolve) => {
    give = resolve;
  });
  return { given, give };
}
const FAILED_TEST_MS = 10_000;
/** The longest that the tries for one message take. */
const ALL_TRIES_MS = 60_000;

describe('[notify-routing] messages outside', () => {
  it('go to every channel that is on, about what is important', async () => {
    const it = world();
    await it.connect(olive, 'one');
    await it.connect(olive, 'two');
    await it.connect(olive, 'off', { isEnabled: false });
    for (const kind of ['reply_received', 'batch_sent', 'weekly_digest'] as const) {
      await raise(
        it,
        kind,
        kind === 'reply_received'
          ? overdue
          : kind === 'batch_sent'
            ? { firstLetters: [ref(1)] }
            : {},
      );
    }
    await it.outside.settled();
    expect(it.channel.sent).toEqual([]);
    await raise(it, 'request_overdue', overdue);
    await raise(it, 'credentials_failed');
    await it.outside.settled();
    expect(it.channel.sent.map(({ target }) => target.settings['address']).sort()).toEqual([
      'https://one.example.org',
      'https://one.example.org',
      'https://two.example.org',
      'https://two.example.org',
    ]);
  });

  it('follow what the person chose for each channel', async () => {
    const it = world();
    await it.connect(olive, 'one', { kinds: ['reply_received'] });
    await it.connect(olive, 'two', { kinds: [] });
    await raise(it, 'credentials_failed');
    await raise(it, 'reply_received', overdue);
    await it.outside.settled();
    expect(it.channel.sent).toHaveLength(1);
    await it.channels.choose(olive.accountId, 'two', { kinds: ['job_failed'] });
    await raise(it, 'job_failed');
    await it.outside.settled();
    expect(it.channel.sent).toHaveLength(2);
  });
});

describe('[notify-privacy] a message outside', () => {
  it('has fixed words, how much it matters, and a link that says nothing', async () => {
    const it = world();
    await it.connect(olive, 'one');
    await raise(it, 'request_overdue', { requests: [ref(1), ref(2)] });
    await it.outside.settled();
    expect(it.channel.sent.map(({ message }) => message)).toEqual([
      {
        text: '2 companies did not answer in time.',
        severity: 'warning',
        link: 'https://unlisted.example.org/messages/id-1',
      },
    ]);
  });

  it('comes with the secret of its channel, which is in no log and no failure', async () => {
    const it = world();
    await it.connect(olive, 'one', { settings: { address: MARKER } });
    it.credentials.addChannel(olive.accountId, 'one');
    await it.credentials.saveChannelSecret(olive.accountId, 'one', `sealed:${MARKER}`);
    await raise(it, 'job_failed');
    await it.outside.settled();
    expect(it.channel.sent[0]?.target.secret?.reveal()).toBe(MARKER);

    it.channel.fail(new Error(`${MARKER} was refused by ${MARKER}`));
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(await failureOf(it)).toEqual({ at: START, problem: 'other' });
    expect(it.logger.entries).toHaveLength(1);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('is not sent without a secret that does not open', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.credentials.addChannel(olive.accountId, 'one');
    await it.credentials.saveChannelSecret(olive.accountId, 'one', MARKER);
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.sent).toEqual([]);
    expect(await failureOf(it)).toMatchObject({ problem: 'secret' });
    expect(it.logger.contains(MARKER)).toBe(false);
  });
});

describe('[notify-failure] a channel that does not work', () => {
  it.each(DELIVERY_PROBLEMS)('is tried three times within a minute (%s)', async (problem) => {
    const it = world();
    await it.connect(olive, 'one');
    it.channel.fail(problem);
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.tries).toBe(3);
    await it.outside.settled();
    expect(await failureOf(it)).toEqual({ at: START, problem });
    expect(it.logger.entries).toEqual([
      expect.objectContaining({
        level: 'warn',
        fields: {
          channelId: 'one',
          channel: 'fake',
          problem,
          problemCode: 'MESSAGES-01',
          error: 'ChannelError',
        },
      }),
    ]);
    expect(it.timers.count).toBe(0);
  });

  it('holds nobody up, also when it never answers, and is told to stop', async () => {
    const it = world();
    await it.connect(olive, 'one');
    await it.connect(manager, 'two', { kind: 'other' });
    it.channel.hang();
    // These would never end if anything waited for the channel.
    await raise(it, 'job_failed');
    expect(await it.inboxOf(olive)).toEqual(['id-1']);
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.tries).toBe(3);
    expect(it.channel.stopped).toBe(3);
    await it.outside.settled();
    expect(await failureOf(it)).toMatchObject({ problem: 'no-answer' });
    expect(it.timers.count).toBe(0);
  });

  it('counts as working again when a later try or message arrives', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.channel.fail('not-reached', 2);
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.sent).toHaveLength(1);
    expect(await failureOf(it)).toBeUndefined();
    expect(it.logger.entries).toEqual([]);

    it.channel.fail('not-reached', 6);
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(await failureOf(it)).toMatchObject({ problem: 'not-reached' });
    // The same failure again is no news.
    expect(it.logger.entries).toHaveLength(1);
    await raise(it, 'job_failed');
    await it.outside.settled();
    expect(await failureOf(it)).toBeUndefined();
    it.channel.fail('not-reached', 3);
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.logger.entries).toHaveLength(2);
  });

  it('keeps nothing from the others, whatever is wrong with it', async () => {
    const it = world();
    await it.connect(olive, 'one', { kind: 'of-another-version' });
    await it.connect(olive, 'two');
    it.channels.damage('three', olive.accountId);
    await raise(it, 'job_failed');
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.sent).toHaveLength(2);
    expect(await failureOf(it)).toMatchObject({ problem: 'settings' });
    expect(it.logger.entries.map(({ level, fields }) => [level, fields])).toEqual([
      ['error', { channels: 1, column: 'notification_channel.settings' }],
      [
        'warn',
        {
          channelId: 'one',
          channel: 'unknown',
          problem: 'settings',
          problemCode: 'MESSAGES-01',
          error: 'ChannelError',
        },
      ],
    ]);
  });

  it('leaves an entry when the database cannot say which channels there are', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.channels.list = () => Promise.reject(new Error(MARKER));
    await raise(it, 'job_failed');
    await it.outside.settled();
    expect(it.logger.entries).toEqual([
      expect.objectContaining({ level: 'error', fields: { error: 'Error' } }),
    ]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('leaves an entry when its failure cannot be saved', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.channels.saveOutcome = () => Promise.reject(new Error(MARKER));
    it.channel.fail('refused');
    await raise(it, 'job_failed');
    await it.timers.advance(ALL_TRIES_MS);
    await it.outside.settled();
    expect(it.logger.entries.map(({ level }) => level)).toEqual(['warn', 'error']);
    expect(it.logger.contains(MARKER)).toBe(false);
  });
});

describe('[isolation-rule-2] a message that is tried again', () => {
  it('goes nowhere once the access is taken back', async () => {
    const it = world();
    await it.connect(manager, 'one');
    it.channel.fail('not-reached', 1);
    await raise(it, 'job_failed');
    await it.timers.advance(0);
    expect(it.channel.tries).toBe(1);
    it.accessRepository.revoke(ann, manager.accountId);
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.tries).toBe(1);
    expect(await failureOf(it, manager)).toBeUndefined();
    expect(it.logger.entries).toEqual([]);
  });

  it('goes nowhere once the account is disabled', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.channel.fail('not-reached', 1);
    await raise(it, 'job_failed');
    await it.timers.advance(0);
    expect(it.channel.tries).toBe(1);
    it.setStatus(olive, 'disabled');
    await it.timers.advance(ALL_TRIES_MS);
    expect(it.channel.tries).toBe(1);
    expect(await failureOf(it)).toBeUndefined();
    expect(it.logger.entries).toEqual([]);
  });

  it('goes nowhere once the channel is off, removed or not wanted for it', async () => {
    for (const change of [
      ({ channels }: World) => channels.choose(olive.accountId, 'one', { isEnabled: false }),
      ({ channels }: World) => channels.choose(olive.accountId, 'one', { kinds: [] }),
      ({ channels }: World) => channels.remove(olive.accountId, 'one'),
    ]) {
      const it = world();
      await it.connect(olive, 'one');
      it.channel.fail('not-reached', 1);
      await raise(it, 'job_failed');
      await it.timers.advance(0);
      await change(it);
      await it.timers.advance(ALL_TRIES_MS);
      expect(it.channel.tries).toBe(1);
    }
  });
});

describe('[notify-failure] when the app stops', () => {
  it('ends every try at once, and says how many messages did not go', async () => {
    const it = world();
    await it.connect(olive, 'one');
    await it.connect(manager, 'two');
    it.channel.hang();
    await raise(it, 'job_failed');
    await it.timers.advance(0);
    await it.outside.stop();
    expect(it.channel.stopped).toBe(2);
    expect(it.timers.count).toBe(0);
    expect(it.logger.entries).toEqual([
      expect.objectContaining({ level: 'warn', fields: { messages: 2 } }),
    ]);
    expect(await failureOf(it)).toBeUndefined();
    await raise(it, 'job_failed');
    await it.outside.settled();
    expect(it.channel.tries).toBe(2);
    expect(await it.inboxOf(olive)).toHaveLength(2);
  });

  it('sends nothing more, also when the secret of the channel is being read', async () => {
    const it = world();
    await it.connect(olive, 'one');
    const read = signal();
    const isReading = signal();
    it.credentials.findChannelSecret = async () => {
      isReading.give();
      await read.given;
      return { sealedSecret: undefined };
    };
    await raise(it, 'job_failed');
    await isReading.given;
    const stopped = it.outside.stop();
    read.give();
    await stopped;
    expect(it.channel.tries).toBe(0);
    expect(it.logger.entries).toEqual([
      expect.objectContaining({ level: 'warn', fields: { messages: 1 } }),
    ]);
    expect(await failureOf(it)).toBeUndefined();
  });

  it('says nothing of the channel for a test message that it cuts off', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.channel.hang();
    const test = it.outside.sendTest(olive.accountId, 'one');
    await it.timers.advance(0);
    expect(it.channel.tries).toBe(1);
    await it.outside.stop();
    const stopped = { ok: false, reason: 'stopped' };
    expect(await test).toEqual(stopped);
    expect(await it.outside.sendTest(olive.accountId, 'one')).toEqual(stopped);
    expect(it.channel.tries).toBe(1);
    expect(await failureOf(it)).toBeUndefined();
    expect(it.logger.entries).toEqual([]);
  });

  it('says nothing when all messages have gone', async () => {
    const it = world();
    await it.connect(olive, 'one');
    await raise(it, 'job_failed');
    await it.outside.settled();
    await it.outside.stop();
    expect(it.logger.entries).toEqual([]);
  });
});

describe('[notify-contract] a test message', () => {
  it('goes to one channel at once, also when it is off, and shows whether it works', async () => {
    const it = world();
    await it.connect(olive, 'one', { isEnabled: false, kinds: [] });
    it.channel.fail('sign-in-refused', 1);
    const test = () => it.outside.sendTest(olive.accountId, 'one');
    const failed = test();
    await it.timers.advance(FAILED_TEST_MS);
    expect(await failed).toEqual({ ok: false, reason: 'failed', problem: 'sign-in-refused' });
    expect(await failureOf(it)).toMatchObject({ problem: 'sign-in-refused' });
    expect(await test()).toEqual({ ok: true });
    expect(it.channel.sent[0]?.message).toEqual({
      text: 'This is a test from Unlisted.',
      severity: 'info',
      link: 'https://unlisted.example.org/',
    });
    expect(await failureOf(it)).toBeUndefined();
  });

  it('[isolation-rule-2] goes to no channel of another account', async () => {
    const it = world();
    await it.connect(olive, 'one');
    const none = { ok: false, reason: 'no-such-channel' };
    expect(await it.outside.sendTest(manager.accountId, 'one')).toEqual(none);
    expect(await it.outside.sendTest(olive.accountId, 'never-was')).toEqual(none);
    expect(it.channel.tries).toBe(0);
  });
});

describe('[outbound-urls] a test message that fails', () => {
  it.each(['not-reached', 'refused', 'no-answer'] as const)(
    'takes the same time whatever is wrong, and shows nothing before: %s',
    async (problem) => {
      const it = world();
      await it.connect(olive, 'one');
      if (problem === 'no-answer') it.channel.hang();
      else it.channel.fail(problem);
      let isOver = false;
      const test = it.outside.sendTest(olive.accountId, 'one').finally(() => (isOver = true));
      await it.timers.advance(FAILED_TEST_MS - 1);
      expect(it.channel.tries).toBe(1);
      expect([isOver, await failureOf(it)]).toEqual([false, undefined]);
      it.clock.advanceMs(FAILED_TEST_MS);
      await it.timers.advance(1);
      expect(await test).toEqual({ ok: false, reason: 'failed', problem });
      const at = new Date(START.getTime() + FAILED_TEST_MS);
      expect(await failureOf(it)).toEqual({ problem, at });
    },
  );

  it('does not keep the app from stopping, which waits for it', async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.channel.fail('refused');
    let isOver = false;
    const test = it.outside.sendTest(olive.accountId, 'one').finally(() => (isOver = true));
    await it.timers.advance(1);
    await it.outside.stop();
    expect(isOver).toBe(true);
    expect(await test).toEqual({ ok: false, reason: 'stopped' });
    expect(await failureOf(it)).toBeUndefined();
  });
});

describe('[notify-failure] a channel that is entered again while a message is on its way', () => {
  /** As with "Change" in the settings, maybe in another tab. */
  const enter = async (it: World, address: string, token: string) => {
    it.channels.enter(olive.accountId, 'one', { address });
    await it.credentials.saveChannelSecret(olive.accountId, 'one', `sealed:${token}`);
  };
  const connected = async () => {
    const it = world();
    await it.connect(olive, 'one');
    it.credentials.addChannel(olive.accountId, 'one');
    await enter(it, 'https://one.example.org', 'token-1');
    return it;
  };

  it.each([
    ['another address', 'https://other.example.org', 'token-1'],
    ['another secret', 'https://one.example.org', 'token-2'],
  ])('shows nothing of a test that failed before: %s', async (_what, address, token) => {
    const it = await connected();
    it.channel.fail('sign-in-refused', 1);
    const test = it.outside.sendTest(olive.accountId, 'one');
    await it.timers.advance(1);
    await enter(it, address, token);
    await it.timers.advance(FAILED_TEST_MS);
    expect(await test).toEqual({ ok: false, reason: 'changed' });
    expect(await failureOf(it)).toBeUndefined();
    expect(it.logger.entries).toEqual([]);
  });

  it('shows the failure when the same was entered again', async () => {
    const it = await connected();
    it.channel.fail('sign-in-refused', 1);
    const test = it.outside.sendTest(olive.accountId, 'one');
    await it.timers.advance(1);
    await enter(it, 'https://one.example.org', 'token-1');
    await it.timers.advance(FAILED_TEST_MS);
    expect(await test).toMatchObject({ reason: 'failed' });
    expect(await failureOf(it)).toMatchObject({ problem: 'sign-in-refused' });
  });

  it('says that the channel is gone when it was removed during its test', async () => {
    const it = await connected();
    it.channel.fail('refused');
    const test = it.outside.sendTest(olive.accountId, 'one');
    await it.timers.advance(1);
    await it.channels.remove(olive.accountId, 'one');
    await it.timers.advance(FAILED_TEST_MS);
    expect(await test).toEqual({ ok: false, reason: 'no-such-channel' });
    expect(it.logger.entries).toEqual([]);
  });

  it('shows nothing of a message whose last try was with what was there before', async () => {
    const it = await connected();
    it.channel.fail('refused', 2);
    await raise(it, 'job_failed');
    // The third try hangs, and the channel is entered again meanwhile.
    await it.timers.advance(5_000);
    it.channel.hang();
    await it.timers.advance(15_000);
    expect(it.channel.tries).toBe(3);
    await enter(it, 'https://other.example.org', 'token-2');
    await it.timers.advance(ALL_TRIES_MS);
    await it.outside.settled();
    expect(await failureOf(it)).toBeUndefined();
    expect(it.logger.entries).toEqual([]);
  });

  it('shows the failure of a message whose last try was with what is there now', async () => {
    const it = await connected();
    it.channel.fail('refused');
    await raise(it, 'job_failed');
    await it.timers.advance(0);
    await enter(it, 'https://other.example.org', 'token-2');
    await it.timers.advance(ALL_TRIES_MS);
    await it.outside.settled();
    expect(await failureOf(it)).toMatchObject({ problem: 'refused' });
  });
});

describe('[isolation-rule-6] a failure of a channel', () => {
  it('has a fixed message', () => {
    const cause = new Error(MARKER);
    expect(new ChannelError('refused', { cause }).message).not.toContain(MARKER);
  });
});
