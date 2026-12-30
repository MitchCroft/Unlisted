import { cp, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import {
  CredentialReader,
  CredentialStore,
  Secret,
  asAccountId,
  asPersonId,
  type Logger,
  type SecretBox,
} from '@unlisted/core';
import { credentialRepositoryFor } from '@unlisted/db';
import { FakeClock, RecordingLogger, SequentialIdGenerator } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
// The package keeps these to itself. The app always migrates with the shipped steps, so only the
// package's own tools can make a database that is waiting for a later one.
import { migrationsFolderFor } from '../../../../packages/db/src/migrations.js';
import { openSqlite } from '../../../../packages/db/src/sqlite.js';
import {
  addMigration,
  seedAccounts,
  seedPerson,
} from '../../../../packages/db/src/test-support.js';
import { AesGcmSecretBox } from './aes-gcm-secret-box.js';

/** Holds characters that every encoding below changes. */
const PASSWORD = 'marker+password/with spaces?&=%';
const TOKEN = 'marker+token/with spaces?&=%';
const KEY = Buffer.alloc(32, 7);

const alice = asAccountId('account-alice');
const first = asPersonId('person-1');
const second = asPersonId('person-2');

/** The forms in which a value could be written by mistake. */
function formsOf(value: string): Buffer[] {
  const bytes = Buffer.from(value);
  return [
    bytes,
    Buffer.from(value, 'utf16le'),
    // Without the last characters, which depend on what follows the value.
    ...(['base64', 'base64url', 'hex'] as const).map((encoding) =>
      Buffer.from(bytes.toString(encoding).replace(/.{0,2}=*$/, '')),
    ),
    Buffer.from(encodeURIComponent(value)),
  ];
}

/** The files, by name, that hold one of the values in some form. */
async function filesHolding(folder: string, values: readonly string[]): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries.filter((each) => each.isFile())) {
    const content = await readFile(join(entry.parentPath, entry.name));
    if (values.some((value) => formsOf(value).some((form) => content.includes(form)))) {
      found.push(entry.name);
    }
  }
  return found.sort();
}

/** Stores a mailbox password and a token, upgrades the database, and passes the open folder on. */
async function withStoredSecrets(
  box: SecretBox,
  check: (context: {
    readonly folder: string;
    readonly names: readonly string[];
    readonly store: CredentialStore;
    readonly connectionId: string;
    readonly run: (statement: string) => void;
    readonly storeWith: (other: SecretBox) => CredentialStore;
    readonly readerWith: (other: SecretBox, logger?: Logger) => CredentialReader;
    readonly sealedValues: () => readonly string[];
  }) => Promise<void>,
): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'unlisted-secrets-')));
  const folder = join(root, 'data');
  const migrationsFolder = join(root, 'migrations');
  const options = {
    path: join(folder, 'unlisted.db'),
    clock: new FakeClock(new Date('2026-12-29T00:00:00Z')),
    appVersion: '0.0.0-test',
    migrationsFolder,
  };
  const save = (store: CredentialStore, id: string | undefined, secret: Secret) =>
    store.saveMailConnection({
      id,
      personId: first,
      kind: 'smtp',
      preset: undefined,
      settings: { user: 'one@example.org' },
      secret,
    });
  try {
    await cp(migrationsFolderFor('sqlite'), migrationsFolder, { recursive: true });
    const before = await openSqlite(options);
    let connectionId: string;
    try {
      const { db, schema } = before;
      db.insert(schema.account)
        .values(seedAccounts([alice]))
        .run();
      db.insert(schema.person)
        .values([seedPerson(first, alice), seedPerson(second, alice)])
        .run();
      db.insert(schema.notificationChannel)
        .values({
          id: 'channel-1',
          accountId: alice,
          kind: 'ntfy',
          settings: {},
          enabled: true,
          eventFilters: [],
        })
        .run();
      const store = new CredentialStore(
        credentialRepositoryFor(before),
        box,
        new SequentialIdGenerator(),
      );
      connectionId = (await save(store, undefined, new Secret(PASSWORD))).id;
      await store.saveChannelSecret(alice, 'channel-1', new Secret(TOKEN));
    } finally {
      await before.close();
    }

    await addMigration(migrationsFolder, 'later', [`UPDATE person SET status = 'changed'`]);
    const database = await openSqlite(options);
    try {
      const repository = credentialRepositoryFor(database);
      const storeWith = (other: SecretBox): CredentialStore =>
        new CredentialStore(repository, other, new SequentialIdGenerator());
      const store = storeWith(box);
      // Again, so that the write-ahead log of the open database holds them too. SQLite writes nothing
      // for a value that has not changed, so they are taken away first.
      await store.removeMailSecret(first, connectionId);
      await store.removeChannelSecret(alice, 'channel-1');
      await save(store, connectionId, new Secret(PASSWORD));
      await store.saveChannelSecret(alice, 'channel-1', new Secret(TOKEN));
      await check({
        folder,
        names: (await readdir(folder, { recursive: true })).sort(),
        store,
        connectionId,
        run: (statement) => {
          database.db.run(statement);
        },
        storeWith,
        readerWith: (other, logger = new RecordingLogger()) =>
          new CredentialReader(repository, other, logger),
        sealedValues: () => {
          const { mailConnection, notificationChannel } = database.schema;
          return [mailConnection, notificationChannel]
            .flatMap((table) =>
              database.db.select({ sealed: table.encryptedSecret }).from(table).all(),
            )
            .map(({ sealed }) => sealed ?? '');
        },
      });
    } finally {
      await database.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const box = new AesGcmSecretBox(KEY);

describe('[encryption-at-rest] secrets stored with AesGcmSecretBox', () => {
  const COPY = 'unlisted.db.v';

  it('are in neither the database file, its write-ahead log nor the copy before an upgrade', async () => {
    await withStoredSecrets(box, async ({ folder, names, readerWith, connectionId }) => {
      expect(names).toContain('unlisted.db-wal');
      expect(names.some((name) => name.includes(COPY))).toBe(true);
      expect(await filesHolding(folder, [PASSWORD, TOKEN, KEY.toString('latin1')])).toEqual([]);
      // They are really there, sealed.
      const opened = await readerWith(box).openMailConnection(first, connectionId);
      expect(opened?.credential.state === 'stored' && opened.credential.secret.reveal()).toBe(
        PASSWORD,
      );
    });
  });

  it.each<[string, (value: string) => string]>([
    ['as they are', (value) => value],
    ['as base64', (value) => Buffer.from(value).toString('base64')],
    ['as part of an address', encodeURIComponent],
  ])('would be found in all three if they were written %s', async (_case, write) => {
    const careless: SecretBox = { seal: write, open: (sealed) => sealed };
    await withStoredSecrets(careless, async ({ folder }) => {
      for (const value of [PASSWORD, TOKEN]) {
        const found = await filesHolding(folder, [value]);
        expect(found).toContain('unlisted.db');
        expect(found).toContain('unlisted.db-wal');
        expect(found.some((name) => name.startsWith(COPY))).toBe(true);
      }
    });
  });

  it('do not open when the row is moved to another person or purpose', async () => {
    await withStoredSecrets(box, async ({ run, store, readerWith, connectionId }) => {
      const reader = readerWith(box);
      run(
        `INSERT INTO mail_connection (id, person_id, kind, settings, encrypted_secret)
         SELECT 'copy', 'person-2', kind, settings, encrypted_secret FROM mail_connection`,
      );
      run(`UPDATE notification_channel SET encrypted_secret =
             (SELECT encrypted_secret FROM mail_connection WHERE id = 'copy')`);
      expect((await reader.openMailConnection(second, 'copy'))?.credential).toEqual({
        state: 'reconnect',
      });
      expect(await reader.openChannelSecret(alice, 'channel-1')).toEqual({ state: 'reconnect' });
      expect((await store.findMailConnection(first, connectionId))?.secretState).toBe('stored');

      run(`UPDATE mail_connection SET person_id = 'person-2' WHERE id <> 'copy'`);
      expect((await store.findMailConnection(second, connectionId))?.secretState).toBe('reconnect');
    });
  });

  it('are in no error when the database refuses them', async () => {
    await withStoredSecrets(box, async ({ run, store, connectionId }) => {
      run(`CREATE TRIGGER stop BEFORE UPDATE ON mail_connection
             BEGIN SELECT RAISE(ABORT, 'stopped here'); END`);
      const error: unknown = await store
        .saveMailConnection({
          id: connectionId,
          personId: first,
          kind: 'smtp',
          preset: undefined,
          settings: { user: 'one@example.org' },
          secret: new Secret('marker-second'),
        })
        .catch((caught: unknown) => caught);
      const shown = inspect(error, { depth: null, showHidden: true });
      expect(shown).toContain('SQLITE_CONSTRAINT_TRIGGER');
      expect(shown).not.toMatch(/marker|v1\.|example\.org/);
    });
  });
});

describe('[key-loss] secrets stored with another key', () => {
  it('ask to reconnect, stay as they are, and open again with the right key', async () => {
    await withStoredSecrets(box, async ({ store, storeWith, readerWith, connectionId }) => {
      const other = new AesGcmSecretBox(Buffer.alloc(32, 8));
      const [shown] = await storeWith(other).listMailConnections(first);
      expect(shown).toMatchObject({ id: connectionId, secretState: 'reconnect' });
      expect(await storeWith(other).channelSecretState(alice, 'channel-1')).toBe('reconnect');
      const opened = await readerWith(other).openMailConnection(first, connectionId);
      expect(opened?.credential).toEqual({ state: 'reconnect' });

      expect((await store.findMailConnection(first, connectionId))?.secretState).toBe('stored');
      expect(await store.channelSecretState(alice, 'channel-1')).toBe('stored');
    });
  });

  it('[secret-storage] leave one warning each in the log, without the secret, the sealed value or a key', async () => {
    await withStoredSecrets(box, async ({ readerWith, sealedValues, connectionId }) => {
      const otherKey = Buffer.alloc(32, 8);
      const logger = new RecordingLogger();
      const reader = readerWith(new AesGcmSecretBox(otherKey), logger);
      for (let job = 0; job < 2; job += 1) {
        await reader.openMailConnection(first, connectionId);
        await reader.openChannelSecret(alice, 'channel-1');
      }
      expect(logger.entries).toMatchObject([
        { level: 'warn', fields: { belongsTo: 'mailbox', id: connectionId } },
        { level: 'warn', fields: { belongsTo: 'notification channel', id: 'channel-1' } },
      ]);

      const written = Buffer.from(inspect(logger.entries, { depth: null, showHidden: true }));
      const sealed = sealedValues();
      expect(sealed).toHaveLength(2);
      for (const value of sealed) expect(value).toMatch(/^v1\../);
      const values = [PASSWORD, TOKEN, KEY.toString('latin1'), otherKey.toString('latin1')];
      for (const value of [...values, ...sealed]) {
        expect(formsOf(value).some((form) => written.includes(form))).toBe(false);
      }
      // What the crypto library says when it refuses the key.
      expect(written.toString()).not.toMatch(/unable to authenticate|Unsupported state/);
    });
  });
});
