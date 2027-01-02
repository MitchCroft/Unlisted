import { ChannelError, StopSwitch, type NotifyMessage, type NotifyTarget } from '@unlisted/core';
import {
  FakeNameLookup,
  FakeTimers,
  FakeTokenGenerator,
  type FakeNtfyServer,
} from '@unlisted/testing';
import { NtfyChannel, type NtfyChannelParts } from './ntfy-channel.js';

const LOOPBACK = '127.0.0.1';

export interface ChannelHere {
  readonly channel: NtfyChannel;
  readonly names: FakeNameLookup;
  readonly timers: FakeTimers;
}

/** A channel that may connect to this server on this machine, and to no other one here. */
export function channelFor(
  server: FakeNtfyServer,
  parts: Partial<NtfyChannelParts> = {},
): ChannelHere {
  const names = new FakeNameLookup().set('localhost', [LOOPBACK]).set('ntfy.localhost', [LOOPBACK]);
  const timers = new FakeTimers();
  const channel = new NtfyChannel({
    ...{ names, timers, tokens: new FakeTokenGenerator(), appServer: undefined },
    allowed: [server.address],
    certificates: server.certificatePem,
    ...parts,
  });
  return { channel, names, timers };
}

export const message: NotifyMessage = {
  text: '2 companies did not answer in time.',
  severity: 'warning',
  link: 'https://unlisted.example.org/messages/0c6d3b1e-5f0a-4b7e-9d53-000000000001',
};

/** What is stored of what somebody typed. */
export function targetOf(
  channel: NtfyChannel,
  typed: Readonly<Record<string, string>>,
): NotifyTarget {
  const prepared = channel.prepare(typed, 'new');
  if (!prepared.ok) throw new Error(`Refused: ${JSON.stringify(prepared.problems)}`);
  return { settings: prepared.settings, secret: prepared.secret };
}

/** Undefined when the message went. */
export function failureOf(
  channel: NtfyChannel,
  target: NotifyTarget,
  stop = new StopSwitch(),
): Promise<ChannelError | undefined> {
  return channel.send(target, message, stop).then(
    () => undefined,
    (error: unknown) => {
      if (error instanceof ChannelError) return error;
      throw error;
    },
  );
}
