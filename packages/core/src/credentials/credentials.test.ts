import { FakeCredentialRepository, SequentialIdGenerator } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asPersonId } from '../ids.js';
import type { SecretBox, SecretContext } from '../ports/secret-box.js';
import { CredentialReader } from './credential-reader.js';
import { CredentialStore } from './credential-store.js';
import { Secret, SecretUnreadableError } from './secret.js';

const PASSWORD = 'marker-password';

/** Not encryption: it remembers what it sealed. Each one acts as a different key. */
class TestBox implements SecretBox {
  private readonly sealed = new Map<string, readonly [string, string]>();

  seal(plaintext: string, context: SecretContext): string {
    const name = `sealed-${String(this.sealed.size + 1)}`;
    this.sealed.set(name, [plaintext, JSON.stringify(context)]);
    return name;
  }

  open(sealed: string, context: SecretContext): string {
    const [plaintext, sealedFor] = this.sealed.get(sealed) ?? [];
    if (plaintext === undefined || sealedFor !== JSON.stringify(context)) {
      throw new SecretUnreadableError('refused');
    }
    return plaintext;
  }
}

const alice = asAccountId('account-alice');
const first = asPersonId('person-1');
const second = asPersonId('person-2');
const settings = { user: 'one@example.org' };
const mailbox = { id: undefined, kind: 'smtp', preset: undefined, settings };

function setUp(box: SecretBox = new TestBox(), repository = new FakeCredentialRepository()) {
  repository.addChannel(alice, 'channel-1');
  return {
    repository,
    store: new CredentialStore(repository, box, new SequentialIdGenerator()),
    reader: new CredentialReader(repository, box),
  };
}

describe('[isolation-rule-6] reading a mailbox', () => {
  it('says that a secret is stored, and never what it is', async () => {
    const { store, repository } = setUp();
    const saved = await store.saveMailConnection({
      ...mailbox,
      personId: first,
      secret: new Secret(PASSWORD),
    });
    expect(saved).toStrictEqual({
      ...mailbox,
      id: saved.id,
      personId: first,
      lastTest: undefined,
      secretState: 'stored',
    });
    expect(await store.findMailConnection(first, saved.id)).toStrictEqual(saved);
    expect(await store.listMailConnections(first)).toStrictEqual([saved]);
    expect(JSON.stringify(await repository.listMailConnections(first))).not.toContain(PASSWORD);
  });

  it('gives the secret only to the reader', async () => {
    const { store, reader } = setUp();
    const { id } = await store.saveMailConnection({
      ...mailbox,
      personId: first,
      secret: new Secret(PASSWORD),
    });
    const opened = await reader.openMailConnection(first, id);
    expect(opened).toMatchObject({ id, personId: first, settings });
    expect(opened?.credential.state === 'stored' && opened.credential.secret.reveal()).toBe(
      PASSWORD,
    );
    expect(await reader.openMailConnection(second, id)).toBeUndefined();
  });

  it('says when a mailbox has no secret', async () => {
    const { store, reader } = setUp();
    const { id, secretState } = await store.saveMailConnection({
      ...mailbox,
      personId: first,
      secret: undefined,
    });
    expect(secretState).toBe('none');
    expect((await reader.openMailConnection(first, id))?.credential).toEqual({ state: 'none' });
  });

  it('forgets the last test when the settings change', async () => {
    const { store } = setUp();
    const input = { ...mailbox, personId: first, secret: new Secret(PASSWORD) };
    const { id } = await store.saveMailConnection(input);
    const test = { at: new Date(0), result: 'passed' };
    await store.recordMailTest(first, id, test);
    expect((await store.findMailConnection(first, id))?.lastTest).toEqual(test);
    expect((await store.saveMailConnection({ ...input, id })).lastTest).toBeUndefined();
  });

  it('removes a mailbox with its secret', async () => {
    const { store, repository } = setUp();
    const { id } = await store.saveMailConnection({
      ...mailbox,
      personId: first,
      secret: new Secret(PASSWORD),
    });
    await store.removeMailConnection(first, id);
    expect(await repository.listMailConnections(first)).toEqual([]);
  });
});

describe('[isolation-rule-6] the secret of a notification channel', () => {
  it('is shown as stored, and given only to the reader', async () => {
    const { store, reader } = setUp();
    expect(await store.channelSecretState(alice, 'channel-1')).toBe('none');
    await store.saveChannelSecret(alice, 'channel-1', new Secret(PASSWORD));
    expect(await store.channelSecretState(alice, 'channel-1')).toBe('stored');
    const opened = await reader.openChannelSecret(alice, 'channel-1');
    expect(opened?.state === 'stored' && opened.secret.reveal()).toBe(PASSWORD);
    await store.saveChannelSecret(alice, 'channel-1', undefined);
    expect(await reader.openChannelSecret(alice, 'channel-1')).toEqual({ state: 'none' });
  });

  it('is unknown for a channel the account does not have', async () => {
    const { store, reader } = setUp();
    expect(await store.channelSecretState(alice, 'missing')).toBeUndefined();
    expect(await reader.openChannelSecret(alice, 'missing')).toBeUndefined();
    await expect(store.saveChannelSecret(alice, 'missing', new Secret(PASSWORD))).rejects.toThrow(
      'no such notification channel',
    );
  });
});

describe('[key-loss] secrets sealed with another key', () => {
  it('ask to reconnect, stay stored, and come back with the right key', async () => {
    const before = setUp();
    const { repository } = before;
    const save = (store: CredentialStore, id: string | undefined, secret: string) =>
      store.saveMailConnection({ ...mailbox, id, personId: first, secret: new Secret(secret) });
    const one = await save(before.store, undefined, PASSWORD);
    const two = await save(before.store, undefined, PASSWORD);
    await before.store.saveChannelSecret(alice, 'channel-1', new Secret(PASSWORD));

    const box = new TestBox();
    const store = new CredentialStore(repository, box, new SequentialIdGenerator());
    const reader = new CredentialReader(repository, box);
    const states = async (from: CredentialStore) =>
      (await from.listMailConnections(first)).map(({ secretState }) => secretState);
    const stored = await repository.listMailConnections(first);

    expect(await states(store)).toEqual(['reconnect', 'reconnect']);
    expect(await store.channelSecretState(alice, 'channel-1')).toBe('reconnect');
    expect(await reader.openChannelSecret(alice, 'channel-1')).toEqual({ state: 'reconnect' });
    expect(await reader.openMailConnection(first, one.id)).toMatchObject({
      settings,
      credential: { state: 'reconnect' },
    });
    expect(await repository.listMailConnections(first)).toEqual(stored);
    expect(await states(before.store)).toEqual(['stored', 'stored']);

    await save(store, two.id, 'a-new-password');
    expect(await states(store)).toEqual(['reconnect', 'stored']);
    expect(await store.channelSecretState(alice, 'channel-1')).toBe('reconnect');
  });

  it('does not take another failure for a lost key', async () => {
    const box = new TestBox();
    const { store } = setUp(box);
    await store.saveChannelSecret(alice, 'channel-1', new Secret(PASSWORD));
    box.open = () => {
      throw new TypeError('a bug');
    };
    await expect(store.channelSecretState(alice, 'channel-1')).rejects.toThrow('a bug');
  });
});

describe('[encryption-at-rest] a secret that cannot be stored', () => {
  it('stays out of the result, and what was stored stays', async () => {
    const { store, repository } = setUp();
    const save = (secret: string, id?: string) =>
      store.saveMailConnection({ ...mailbox, id, personId: first, secret: new Secret(secret) });
    const { id } = await save(PASSWORD);
    const stored = await repository.listMailConnections(first);
    repository.saveMailConnection = () => Promise.reject(new Error('disk full'));
    await expect(save('another-marker', id)).rejects.toThrow(/^disk full$/);
    expect(await repository.listMailConnections(first)).toEqual(stored);
  });

  it('is not written at all when it cannot be sealed', async () => {
    const box = new TestBox();
    const { store, repository } = setUp(box);
    box.seal = () => {
      throw new Error('no cipher');
    };
    await expect(
      store.saveMailConnection({ ...mailbox, personId: first, secret: new Secret(PASSWORD) }),
    ).rejects.toThrow(/^no cipher$/);
    expect(await repository.listMailConnections(first)).toEqual([]);
  });
});

describe('[encryption-at-rest] Secret', () => {
  const secret = new Secret(PASSWORD);

  it('gives its value only when asked for it', () => {
    expect(secret.reveal()).toBe(PASSWORD);
    expect(String(secret)).toBe('[secret]');
    expect(JSON.stringify({ secret })).toBe('{"secret":"[secret]"}');
    expect(Object.entries(secret)).toEqual([]);
  });

  it('does not reach a test snapshot', () => {
    expect({ secret }).toMatchInlineSnapshot(`
      {
        "secret": "[secret]",
      }
    `);
  });

  it('refuses an empty value', () => {
    expect(() => new Secret('')).toThrow('A secret cannot be empty');
  });
});
