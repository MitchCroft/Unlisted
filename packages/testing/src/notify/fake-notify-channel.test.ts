import { FakeNotifyChannel } from './fake-notify-channel.js';
import { describeNotifyChannelContract } from './notify-channel-contract.js';

describeNotifyChannelContract('FakeNotifyChannel', () => {
  const channel = new FakeNotifyChannel();
  return Promise.resolve({
    channel,
    target: { settings: { address: 'https://ntfy.example.org' }, secret: undefined },
    received: () => channel.sent.map(({ message: { text, link } }) => ({ text, link })),
    refuse: () => {
      channel.fail('refused');
    },
    hang: () => {
      channel.hang();
    },
    close: () => Promise.resolve(),
  });
});
