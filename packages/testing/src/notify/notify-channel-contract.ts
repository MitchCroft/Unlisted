import { inspect } from 'node:util';
import {
  ChannelError,
  DELIVERY_PROBLEMS,
  Secret,
  StopSwitch,
  type NotifyChannel,
  type NotifyMessage,
  type NotifyTarget,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one channel, with something that stands in for the other side. */
export interface NotifyChannelHarness {
  readonly channel: NotifyChannel;
  /** Settings and a secret with which the other side takes messages. */
  readonly target: NotifyTarget;
  /** The text and the link of each message that the other side took. */
  received(): readonly Pick<NotifyMessage, 'text' | 'link'>[];
  /** From now on the other side refuses, and repeats all that it was sent. */
  refuse(): void;
  /** From now on the other side takes the connection and never answers. */
  hang(): void;
  close(): Promise<void>;
}

const MARKER = 'marker-of-a-secret';
const message = (text: string): NotifyMessage => ({
  text,
  severity: 'warning',
  link: 'https://unlisted.example.org/messages/0c6d3b1e',
});

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

/** The behaviour that every `NotifyChannel` must have, whether a fake or a real one. */
export function describeNotifyChannelContract(
  name: string,
  create: () => Promise<NotifyChannelHarness>,
): void {
  describe(`[notify-contract] NotifyChannel: ${name}`, () => {
    let its: NotifyChannelHarness;
    beforeEach(async () => {
      its = await create();
    });
    afterEach(() => its.close());

    it('says what it is called, and what a person has to fill in', () => {
      const { kind, name: called, fields } = its.channel;
      expect(kind).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(called).not.toBe('');
      expect(new Set(fields.map((field) => field.name)).size).toBe(fields.length);
      for (const { label } of fields) expect(label).not.toBe('');
      const secret = fields.filter(({ isSecret }) => isSecret).map((field) => field.name);
      for (const field of secret) expect(its.target.settings).not.toHaveProperty(field);
    });

    it('sends each message once, with its text and its link', async () => {
      for (const text of ['A company needs something from you.', '3 letters are ready to check.']) {
        await its.channel.send(its.target, message(text), new StopSwitch());
      }
      const { link } = message('');
      expect(its.received()).toEqual([
        { text: 'A company needs something from you.', link },
        { text: '3 letters are ready to check.', link },
      ]);
    });

    it('says why it failed in one of the words for that, and nothing else', async () => {
      const target = { ...its.target, secret: new Secret(MARKER) };
      its.refuse();
      const sent = its.channel.send(target, message(MARKER), new StopSwitch());
      const error = await failureOf(sent);
      expect(error).toBeInstanceOf(ChannelError);
      expect(DELIVERY_PROBLEMS).toContain((error as ChannelError).problem);
      expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain(MARKER);
      expect(its.received()).toEqual([]);
    });

    it('says that settings that are none are none', async () => {
      for (const settings of [{}, { address: 5 }]) {
        const target = { settings, secret: undefined };
        const sent = its.channel.send(target, message('Text'), new StopSwitch());
        expect(await failureOf(sent)).toMatchObject({ problem: 'settings' });
      }
      expect(its.received()).toEqual([]);
    });

    it('ends when it is told to stop', async () => {
      its.hang();
      const stop = new StopSwitch();
      const sent = failureOf(its.channel.send(its.target, message('Text'), stop));
      stop.pull();
      expect(await sent).toBeInstanceOf(ChannelError);
      expect(its.received()).toEqual([]);
    });
  });
}
