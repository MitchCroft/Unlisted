import {
  FakeChannelRepository,
  FakeCredentialRepository,
  FakeNotifyChannel,
  RecordingLogger,
  SequentialIdGenerator,
  messagesCast,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { CredentialReader } from '../credentials/credential-reader.js';
import { CredentialStore } from '../credentials/credential-store.js';
import { KINDS_SENT_OUTSIDE } from '../events/events.js';
import { Channels, MOST_CHANNELS } from './channels.js';

const { MARKER, START, manager, olive } = messagesCast;
const box = {
  seal: (text: string) => `sealed:${text}`,
  open: (sealed: string) => sealed.slice('sealed:'.length),
};

function world() {
  const repository = new FakeChannelRepository();
  const credentials = new FakeCredentialRepository(repository);
  const ids = new SequentialIdGenerator();
  const store = new CredentialStore(credentials, box, ids);
  const channels = new Channels({ repository, plugins: [new FakeNotifyChannel()], store, ids });
  const reader = new CredentialReader(credentials, box, new RecordingLogger());
  const secretOf = async (id: string) => {
    const opened = await reader.openChannelSecret(olive.accountId, id);
    return opened?.state === 'stored' ? opened.secret.reveal() : undefined;
  };
  const its = async () => (await repository.list(olive.accountId)).channels;
  return { channels, credentials, its, repository, secretOf };
}
const address = 'https://one.example.org';

describe('[notify-settings] a new channel', () => {
  it('is on, gets what needs the person, and has its secrets sealed and not in its settings', async () => {
    const { channels, its, secretOf } = world();
    const added = await channels.add(olive.accountId, 'fake', { address, token: MARKER });
    expect(added).toEqual({ ok: true, id: 'id-1', made: {} });
    expect(await its()).toEqual([
      {
        id: 'id-1',
        accountId: olive.accountId,
        kind: 'fake',
        settings: { address },
        isEnabled: true,
        kinds: KINDS_SENT_OUTSIDE,
        failure: undefined,
      },
    ]);
    expect(await secretOf('id-1')).toBe(MARKER);
  });

  it('gives back what the app has made up, once', async () => {
    const { channels, secretOf } = world();
    const added = await channels.add(olive.accountId, 'fake', { address });
    expect(added.ok && added.made['token']?.reveal()).toBe('made-up');
    expect(await secretOf('id-1')).toBe('made-up');
  });

  it('is not added with fields that cannot be used, or of a kind that is none', async () => {
    const { channels, its } = world();
    expect(await channels.add(olive.accountId, 'fake', {})).toMatchObject({
      ok: false,
      reason: 'problems',
      problems: [{ field: 'address' }],
    });
    expect(await channels.add(olive.accountId, 'other', { address })).toEqual({
      ok: false,
      reason: 'no-such-kind',
    });
    expect(await its()).toEqual([]);
  });

  it('is not added to as many as an account can have, also not when several come at the same time', async () => {
    const { channels, its, repository } = world();
    const wanted = Array.from({ length: MOST_CHANNELS + 2 }, () =>
      channels.add(olive.accountId, 'fake', { address }),
    );
    const added = await Promise.all(wanted);
    const tooMany = { ok: false, reason: 'too-many', most: MOST_CHANNELS };
    expect(added.filter(({ ok }) => !ok)).toEqual([tooMany, tooMany]);
    expect(await its()).toHaveLength(MOST_CHANNELS);
    expect(await channels.add(manager.accountId, 'fake', { address })).toMatchObject({ ok: true });
    await repository.remove(olive.accountId, 'id-1');
    expect(await channels.add(olive.accountId, 'fake', { address })).toMatchObject({ ok: true });
  });

  it('is not left behind without its secret when that cannot be saved', async () => {
    const { channels, credentials, its } = world();
    credentials.saveChannelSecret = () => Promise.reject(new Error('made-up'));
    await expect(channels.add(olive.accountId, 'fake', { address })).rejects.toThrow('made-up');
    expect(await its()).toEqual([]);
  });
});

describe('[isolation-rule-6] a channel with another address', () => {
  const added = async () => {
    const it = world();
    await it.channels.add(olive.accountId, 'fake', { address, token: MARKER });
    const choice = { isEnabled: false, kinds: ['reply_received'] } as const;
    await it.repository.choose(olive.accountId, 'id-1', choice);
    const failure = { at: START, problem: 'refused' } as const;
    await it.repository.saveOutcome(olive.accountId, 'id-1', failure);
    return { ...it, choice };
  };
  const other = 'https://two.example.org';

  it('has the secret that was entered with it, and keeps what the person chose', async () => {
    const { channels, choice, its, secretOf } = await added();
    const typed = { address: other, token: 'new' };
    expect(await channels.change(olive.accountId, 'id-1', typed)).toEqual({
      ok: true,
      id: 'id-1',
      made: {},
    });
    expect(await its()).toMatchObject([
      // The failure was about the one before.
      { settings: { address: other }, ...choice, failure: undefined },
    ]);
    expect(await secretOf('id-1')).toBe('new');
  });

  it('never takes the secret from before along', async () => {
    const { channels, its, secretOf } = await added();
    const changed = await channels.change(olive.accountId, 'id-1', { address: other });
    expect(changed).toMatchObject({ ok: true });
    expect(await its()).toMatchObject([{ settings: { address: other } }]);
    expect(await secretOf('id-1')).toBeUndefined();
  });

  it('stays as it is when something cannot be used', async () => {
    const { channels, its, secretOf } = await added();
    const changed = await channels.change(olive.accountId, 'id-1', { token: 'new' });
    expect(changed).toMatchObject({ ok: false, reason: 'problems' });
    expect(await its()).toMatchObject([{ settings: { address }, failure: { problem: 'refused' } }]);
    expect(await secretOf('id-1')).toBe(MARKER);
  });

  it('[isolation-rule-2] is only one of the account itself', async () => {
    const { channels, its, secretOf } = await added();
    const typed = { address: other, token: 'new' };
    const none = { ok: false, reason: 'no-such-channel' };
    expect(await channels.change(manager.accountId, 'id-1', typed)).toEqual(none);
    expect(await channels.change(olive.accountId, 'never-was', typed)).toEqual(none);
    expect(await its()).toMatchObject([{ settings: { address } }]);
    expect(await secretOf('id-1')).toBe(MARKER);
  });
});
