import {
  FakeCredentialRepository,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asPersonId } from '../ids.js';
import type { SecretBox, SecretContext } from '../ports/secret-box.js';
import { CredentialReader } from './credential-reader.js';
import { CredentialStore } from './credential-store.js';
import {
  MailConnectionNotFoundError,
  Secret,
  SecretRequiredError,
  SecretUnreadableError,
} from './secret.js';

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
  const logger = new RecordingLogger();
  return {
    repository,
    logger,
    store: new CredentialStore(repository, box, new SequentialIdGenerator()),
    reader: new CredentialReader(repository, box, logger),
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

  it('records a test on what was tested, and forgets it when the mailbox changes', async () => {
    const { store, reader } = setUp();
    const input = { ...mailbox, personId: first, secret: new Secret(PASSWORD) };
    const { id } = await store.saveMailConnection(input);
    const test = { at: new Date(0), result: 'passed' };
    const tested = await reader.openMailConnection(first, id);
    if (tested === undefined) throw new Error('expected a mailbox');
    expect(await store.recordMailTest(tested, test)).toBe(true);
    expect((await store.findMailConnection(first, id))?.lastTest).toEqual(test);

    expect((await store.saveMailConnection({ ...input, id })).lastTest).toBeUndefined();
    expect(await store.recordMailTest(tested, test)).toBe(false);
    expect((await store.findMailConnection(first, id))?.lastTest).toBeUndefined();
  });

  it('records no test on a mailbox without a secret, which cannot log in', async () => {
    const { store, reader } = setUp();
    const { id } = await store.saveMailConnection({
      ...mailbox,
      personId: first,
      secret: undefined,
    });
    const tested = await reader.openMailConnection(first, id);
    if (tested === undefined) throw new Error('expected a mailbox');
    expect(await store.recordMailTest(tested, { at: new Date(0), result: 'passed' })).toBe(false);
  });

  it('shows the version it opened to nobody', async () => {
    const { store, reader, repository } = setUp();
    const input = { ...mailbox, personId: first, secret: new Secret(PASSWORD) };
    const { id } = await store.saveMailConnection(input);
    const [stored] = await repository.listMailConnections(first);
    const shown = JSON.stringify(await reader.openMailConnection(first, id));
    expect(stored?.sealedSecret).toBeDefined();
    expect(shown).not.toContain(stored?.sealedSecret);
  });

  it('refuses to change a mailbox without its password, and changes nothing', async () => {
    const { store, repository } = setUp();
    const input = { ...mailbox, personId: first };
    const { id } = await store.saveMailConnection({ ...input, secret: new Secret(PASSWORD) });
    const stored = await repository.listMailConnections(first);
    const withAnotherKey = setUp(new TestBox(), repository).store;
    for (const each of [store, withAnotherKey]) {
      await expect(
        each.saveMailConnection({ ...input, id, kind: 'other', secret: undefined }),
      ).rejects.toThrow(SecretRequiredError);
    }
    expect(await repository.listMailConnections(first)).toEqual(stored);
  });

  it('refuses everything that is no password, also when somebody goes around the types', async () => {
    const { store, repository } = setUp();
    const input = { ...mailbox, personId: first };
    const { id } = await store.saveMailConnection({ ...input, secret: new Secret(PASSWORD) });
    const stored = await repository.listMailConnections(first);
    for (const secret of [null, '', undefined]) {
      const given = { ...input, secret: secret as unknown as Secret };
      await expect(store.saveMailConnection({ ...given, id })).rejects.toThrow(SecretRequiredError);
      await expect(store.saveOnlyMailbox(given)).rejects.toThrow(SecretRequiredError);
    }
    expect(await repository.listMailConnections(first)).toEqual(stored);
  });

  it('asks to connect again when the stored text is damaged and empty, on both sides', async () => {
    const { store, reader, repository } = setUp();
    await repository.addMailConnection({
      ...mailbox,
      id: 'mailbox-1',
      personId: first,
      lastTest: undefined,
      sealedSecret: '',
    });
    expect((await store.findMailConnection(first, 'mailbox-1'))?.secretState).toBe('reconnect');
    const opened = await reader.openMailConnection(first, 'mailbox-1');
    expect(opened).toMatchObject({ credential: { state: 'reconnect' }, version: undefined });
  });

  it('takes the password away only when asked to', async () => {
    const { store } = setUp();
    const input = { ...mailbox, personId: first, secret: new Secret(PASSWORD) };
    const { id } = await store.saveMailConnection(input);
    await store.removeMailSecret(first, id);
    expect(await store.findMailConnection(first, id)).toMatchObject({
      settings,
      secretState: 'none',
    });
  });

  it('does not bring a mailbox back that was removed during an edit', async () => {
    const { store } = setUp();
    const input = { ...mailbox, personId: first, secret: new Secret(PASSWORD) };
    const { id } = await store.saveMailConnection(input);
    await store.removeMailConnection(first, id);
    await expect(store.saveMailConnection({ ...input, id })).rejects.toThrow(
      MailConnectionNotFoundError,
    );
    expect(await store.listMailConnections(first)).toEqual([]);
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

describe('[mail-connection] the one mailbox of a person', () => {
  const input = { kind: 'imap', preset: undefined, settings, personId: first };
  const save = (store: CredentialStore, password: string, user = 'one@example.org') =>
    store.saveOnlyMailbox({ ...input, settings: { user }, secret: new Secret(password) });

  it('is added once and replaced after that, with the password that belongs to it', async () => {
    const { store, reader } = setUp();
    const added = await save(store, 'marker-1');
    expect(added).toMatchObject({ isNew: true, mailbox: { settings, secretState: 'stored' } });
    const changed = await save(store, 'marker-2', 'two@example.org');
    expect(changed).toMatchObject({
      isNew: false,
      mailbox: { id: added.mailbox.id, settings: { user: 'two@example.org' }, lastTest: undefined },
    });
    const opened = await reader.openMailConnection(first, added.mailbox.id);
    expect(opened?.credential.state === 'stored' && opened.credential.secret.reveal()).toBe(
      'marker-2',
    );
  });

  it('stays one when two are saved at once, and none is mixed with the other', async () => {
    const { store, reader } = setUp();
    const saved = await Promise.all(
      [1, 2, 3].map((each) => save(store, `marker-${String(each)}`, String(each))),
    );
    expect(saved.filter(({ isNew }) => isNew)).toHaveLength(1);
    const [only, ...more] = await store.listMailConnections(first);
    expect(more).toEqual([]);
    const opened = await reader.openMailConnection(first, only?.id ?? '');
    expect(opened?.credential.state === 'stored' && opened.credential.secret.reveal()).toBe(
      `marker-${String(only?.settings['user'])}`,
    );
  });

  it('is added again when it is removed in the middle of a change', async () => {
    const { store, repository } = setUp();
    const { mailbox: old } = await save(store, 'marker-1');
    const replace = repository.replaceMailConnection.bind(repository);
    repository.replaceMailConnection = async (...given) => {
      await repository.removeMailConnection(first, old.id);
      return replace(...given);
    };
    const saved = await save(store, 'marker-2');
    expect(saved.isNew).toBe(true);
    expect(saved.mailbox.id).not.toBe(old.id);
    expect(await store.listMailConnections(first)).toHaveLength(1);
  });

  const untested = { at: new Date(5), result: 'made-up' };

  it('changes the folders alone, with everything else as it was, and ends the test that runs', async () => {
    const { store, reader } = setUp();
    const { mailbox: saved } = await save(store, PASSWORD);
    const tested = await reader.openMailConnection(first, saved.id);
    if (tested === undefined) throw new Error('expected a mailbox');
    const next = { mailboxes: ['INBOX', 'Junk'], lastTest: untested };
    expect(await store.changeMailboxesToRead(saved, next)).toBe(true);
    expect(await store.listMailConnections(first)).toEqual([
      { ...saved, settings: { ...settings, mailboxes: ['INBOX', 'Junk'] }, lastTest: untested },
    ]);
    // The password is the same, and yet what began before does not count.
    expect(await store.recordMailTest(tested, { at: new Date(9), result: 'passed' })).toBe(false);
    const again = await reader.openMailConnection(first, saved.id);
    expect(again?.credential.state === 'stored' && again.credential.secret.reveal()).toBe(PASSWORD);
    await store.changeMailboxesToRead(saved, { mailboxes: undefined, lastTest: undefined });
    expect((await store.findMailConnection(first, saved.id))?.settings).toEqual(settings);
  });

  it('changes no folders of a mailbox that was saved again or removed at that moment', async () => {
    const { store, repository } = setUp();
    const { mailbox: saved } = await save(store, PASSWORD);
    const find = repository.findMailConnection.bind(repository);
    repository.findMailConnection = async (...given) => {
      const found = await find(...given);
      await save(store, 'marker-new', 'two@example.org');
      return found;
    };
    const next = { mailboxes: ['INBOX'], lastTest: undefined };
    expect(await store.changeMailboxesToRead(saved, next)).toBe(false);
    repository.findMailConnection = find;
    expect((await store.findMailConnection(first, saved.id))?.settings).toEqual({
      user: 'two@example.org',
    });
    await store.removeMailConnection(first, saved.id);
    expect(await store.changeMailboxesToRead(saved, next)).toBe(false);
    expect(await store.listMailConnections(first)).toEqual([]);
  });

  it('leaves a password that does not open as it is when the folders change', async () => {
    const { store, repository } = setUp();
    const { mailbox: saved } = await save(store, PASSWORD);
    const [before] = await repository.listMailConnections(first);
    const other = new CredentialStore(repository, new TestBox(), new SequentialIdGenerator());
    const next = { mailboxes: ['INBOX'], lastTest: undefined };
    expect(await other.changeMailboxesToRead(saved, next)).toBe(true);
    const [after] = await repository.listMailConnections(first);
    expect(after?.sealedSecret).toBe(before?.sealedSecret);
    expect(after?.settings).toEqual({ ...settings, mailboxes: ['INBOX'] });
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
    await store.removeChannelSecret(alice, 'channel-1');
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
    const reader = new CredentialReader(repository, box, new RecordingLogger());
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

describe('[secret-storage] the log about a stored secret that does not open', () => {
  /** Opens everything until `key` says otherwise. Its error holds what the log must not. */
  class KeyedBox extends TestBox {
    key: 'right' | 'wrong' | 'broken' = 'right';

    override open(sealed: string, context: SecretContext): string {
      const plaintext = super.open(sealed, context);
      const words = `marker-key does not open ${sealed}, which holds ${plaintext}`;
      if (this.key === 'wrong') throw new SecretUnreadableError(words);
      if (this.key === 'broken') throw new TypeError(words);
      return plaintext;
    }
  }

  const MESSAGE =
    'A stored password or token does not open with this SECRET_KEY. If the key was changed by ' +
    'mistake, put the old one back, and it works again. If only this one does not open, the ' +
    'stored value is damaged and has to be entered again';
  const warning = (belongsTo: string, id: string) => ({
    level: 'warn',
    message: MESSAGE,
    fields: { problemCode: 'KEY-01', belongsTo, id },
  });

  async function withSecrets() {
    const box = new KeyedBox();
    const parts = setUp(box);
    const save = async (personId: typeof first) =>
      parts.store.saveMailConnection({ ...mailbox, personId, secret: new Secret(PASSWORD) });
    const one = await save(first);
    const two = await save(second);
    await parts.store.saveChannelSecret(alice, 'channel-1', new Secret('marker-token'));
    return { ...parts, box, one, two };
  }

  it('says once for a mailbox and once for a channel what to do, and nothing secret', async () => {
    const { box, reader, repository, logger, one } = await withSecrets();
    box.key = 'wrong';
    const opened = await reader.openMailConnection(first, one.id);
    expect(opened?.credential).toEqual({ state: 'reconnect' });
    expect(await reader.openChannelSecret(alice, 'channel-1')).toEqual({ state: 'reconnect' });
    // This is all there is, so nothing about a value or a length is in it either.
    expect(logger.entries).toEqual([
      warning('mailbox', one.id),
      warning('notification channel', 'channel-1'),
    ]);
    const [stored] = await repository.listMailConnections(first);
    const sealed = stored?.sealedSecret ?? '';
    expect(sealed).not.toBe('');
    for (const text of ['marker', sealed, 'example.org']) {
      expect(logger.contains(text), text).toBe(false);
    }
  });

  it('is not repeated by further jobs, but each secret has its own entry', async () => {
    const { box, reader, logger, one, two } = await withSecrets();
    box.key = 'wrong';
    for (let job = 0; job < 3; job += 1) {
      await reader.openMailConnection(first, one.id);
      await reader.openMailConnection(second, two.id);
      await reader.openChannelSecret(alice, 'channel-1');
    }
    expect(logger.entries).toEqual([
      warning('mailbox', one.id),
      warning('mailbox', two.id),
      warning('notification channel', 'channel-1'),
    ]);
  });

  it('comes again when the secret has opened in between', async () => {
    const { box, reader, logger, one, two } = await withSecrets();
    const openBoth = async (key: typeof box.key) => {
      box.key = key;
      await reader.openMailConnection(first, one.id);
      await reader.openMailConnection(second, two.id);
    };
    await openBoth('wrong');
    box.key = 'right';
    await reader.openMailConnection(first, one.id);
    await openBoth('wrong');
    expect(logger.entries).toEqual([
      warning('mailbox', one.id),
      warning('mailbox', two.id),
      warning('mailbox', one.id),
    ]);
  });

  it('comes again for a new secret when the old one was found to be taken away', async () => {
    const { box, reader, store, logger, one } = await withSecrets();
    box.key = 'wrong';
    await reader.openMailConnection(first, one.id);
    await store.removeMailSecret(first, one.id);
    const opened = await reader.openMailConnection(first, one.id);
    expect(opened?.credential).toEqual({ state: 'none' });
    await store.saveMailConnection({
      ...mailbox,
      id: one.id,
      personId: first,
      secret: new Secret(PASSWORD),
    });
    await reader.openMailConnection(first, one.id);
    expect(logger.entries).toEqual([warning('mailbox', one.id), warning('mailbox', one.id)]);
  });

  it('keeps a mailbox and a channel with the same id apart', async () => {
    const { box, reader, store, repository, logger, one } = await withSecrets();
    repository.addChannel(alice, one.id);
    await store.saveChannelSecret(alice, one.id, new Secret(PASSWORD));
    box.key = 'wrong';
    await reader.openMailConnection(first, one.id);
    await reader.openChannelSecret(alice, one.id);
    expect(logger.entries).toEqual([
      warning('mailbox', one.id),
      warning('notification channel', one.id),
    ]);
  });

  it('has nothing about a secret that opens, that was never stored or that is not there', async () => {
    const { reader, store, repository, logger, one } = await withSecrets();
    const input = { ...mailbox, personId: first, secret: undefined };
    const { id } = await store.saveMailConnection(input);
    repository.addChannel(alice, 'channel-2');
    await reader.openMailConnection(first, one.id);
    await reader.openMailConnection(first, id);
    await reader.openMailConnection(first, 'missing');
    await reader.openChannelSecret(alice, 'channel-1');
    await reader.openChannelSecret(alice, 'channel-2');
    await reader.openChannelSecret(alice, 'missing');
    expect(logger.entries).toEqual([]);
  });

  it('leaves another failure to whoever handles it', async () => {
    const { box, reader, logger, one } = await withSecrets();
    box.key = 'broken';
    await expect(reader.openMailConnection(first, one.id)).rejects.toThrow(TypeError);
    await expect(reader.openChannelSecret(alice, 'channel-1')).rejects.toThrow(TypeError);
    expect(logger.entries).toEqual([]);
  });
});

describe('[encryption-at-rest] a secret that cannot be stored', () => {
  it('stays out of the result, and what was stored stays', async () => {
    const { store, repository } = setUp();
    const save = (secret: string, id?: string) =>
      store.saveMailConnection({ ...mailbox, id, personId: first, secret: new Secret(secret) });
    const { id } = await save(PASSWORD);
    const stored = await repository.listMailConnections(first);
    repository.replaceMailConnection = () => Promise.reject(new Error('disk full'));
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
