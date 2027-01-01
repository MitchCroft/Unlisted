import { Secret } from '@unlisted/core';
import { FakeNtfyServer } from '@unlisted/testing';
import { describeNotifyChannelContract } from '../../testing/src/notify/notify-channel-contract.js';
import { channelFor } from './ntfy-setup.test-helper.js';

describeNotifyChannelContract('NtfyChannel', async () => {
  const server = await FakeNtfyServer.start();
  const { address } = server;
  const secret = new Secret(JSON.stringify({ server: address, topic: 'made-up-topic' }));
  return {
    channel: channelFor(server).channel,
    target: { settings: { server: address }, secret },
    received: () =>
      server.messages.map(({ message, click }) => ({ text: String(message), link: String(click) })),
    refuse: () => {
      server.refuses(403);
    },
    hang: () => {
      server.hangs();
    },
    close: () => server.stop(),
  };
});
