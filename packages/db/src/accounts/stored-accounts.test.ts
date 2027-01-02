import { cp, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AccessService,
  Accounts,
  DatabaseError,
  FailedSignIns,
  PasswordSignIn,
  Secret,
  Sessions,
  SignInLimits,
  DEFAULT_SESSION_LIMITS,
  asAccountId,
  asPersonId,
} from '@unlisted/core';
import {
  FakeClock,
  FakeServiceAuthProvider,
  FakeTimers,
  RecordingLogger,
  SERVICE,
} from '@unlisted/testing';
import { eq, getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
// By path, not by name: this package does not depend on it, only this test does.
import {
  Argon2PasswordHasher,
  RandomTokenGenerator,
  SignedKnownBrowsers,
} from '../../../auth-local/src/index.js';
import { run, type TestDatabase } from '../audit/test-support.js';
import { createAuditRepository } from '../audit/index.js';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import { preparePostgres } from '../postgres.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { createSessionRepository } from '../sessions/index.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  START,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  readJournal,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';
import {
  PASSWORD_ONLY,
  ann,
  ben,
  entry,
  local,
  serviceAccountsOn,
  session,
} from './test-support.js';

/** What is really stored, and what happens to it. */

const emptyPostgres = sharedPostgres();

async function withDatabase(
  open: () => Promise<TestDatabase>,
  use: (database: TestDatabase) => Promise<void>,
): Promise<void> {
  const database = await open();
  try {
    await use(database);
  } finally {
    await database.close();
  }
}

/** The app's own parts on this database, with only the time and the log made up. */
function partsOn(database: TestDatabase) {
  const [clock, timers, logger] = [new FakeClock(START), new FakeTimers(), new RecordingLogger()];
  const ids = { newId: () => crypto.randomUUID() };
  const [hasher, tokens] = [new Argon2PasswordHasher(), new RandomTokenGenerator()];
  const repository = createAccountRepository(database, clock);
  const audit = createAuditRepository(database, clock);
  const failed = new FailedSignIns({ audit, ids, timers, logger });
  const sessions = new Sessions({
    repository: createSessionRepository(database, clock),
    tokens,
    ids,
    clock,
    logger,
    limits: DEFAULT_SESSION_LIMITS,
    ways: PASSWORD_ONLY,
    service: undefined,
  });
  const accounts = new Accounts({
    repository,
    hasher,
    ids,
    ways: PASSWORD_ONLY,
    deciding: undefined,
  });
  const limits = new SignInLimits(timers);
  const provider = new PasswordSignIn({
    accounts: repository,
    sessions,
    hasher,
    browsers: new SignedKnownBrowsers(Buffer.alloc(32, 9), clock),
    limits,
    failed,
    logger,
    timers,
  });
  return { accounts, failed, logger, provider, sessions };
}

describe.each(['sqlite', 'postgres'] as const)('[local-accounts] what %s holds', (dialect) => {
  /** All that is stored, as text. For SQLite the bytes of every file, with what is no longer in use. */
  async function withAll(
    use: (database: TestDatabase, all: () => Promise<string>) => Promise<void>,
  ): Promise<void> {
    if (dialect === 'postgres') {
      const client = await emptyPostgres();
      const database = await preparePostgres(connectPglite(client), APP);
      await use(database as unknown as TestDatabase, async () => {
        const tables = await client.query<{ xml: string }>(
          `select query_to_xml(format('select * from %I', tablename), true, false, '')::text as xml
            from pg_tables where schemaname = 'public'`,
        );
        return tables.rows.map(({ xml }) => xml).join('\n');
      });
      return;
    }
    await withTempFolder(async (folder) => {
      const open = (): Promise<TestDatabase> =>
        openSqlite({ ...APP, path: join(folder, 'unlisted.db') });
      await withDatabase(open, (database) =>
        use(database, async () => {
          const files = await readdir(folder, { recursive: true, withFileTypes: true });
          const texts = files
            .filter((file) => file.isFile())
            .map((file) => readFile(join(file.parentPath, file.name), 'latin1'));
          return (await Promise.all(texts)).join('\n');
        }),
      );
    });
  }

  it('is no password, no token and nothing that was typed by somebody who failed', async () => {
    await withAll(async (database, all) => {
      const { accounts, failed, logger, provider, sessions } = partsOn(database);
      const typed = 'marker horse battery staple';
      const next = 'marker another one entirely';
      const email = 'ann@example.org';
      const added = await accounts.addFirstAdmin({
        displayName: 'Ann Example',
        email,
        password: new Secret(typed),
      });
      if (!added.ok) throw new Error('refused');
      const signIn = (address: string, password: string): ReturnType<typeof provider.signIn> =>
        provider.signIn({
          email: address,
          password: new Secret(password),
          from: '192.0.2.77',
          browser: undefined,
          session: undefined,
        });
      await signIn(email, 'marker wrong password');
      await signIn('marker@example.net', typed);
      await signIn(typed, 'marker wrong password');
      const first = await signIn(email, typed);
      await accounts.setPassword(added.accountId, new Secret(next), added.accountId);
      const second = await signIn(email, next);
      await failed.stop();
      if (!first.ok || !second.ok) throw new Error('refused');
      expect(await sessions.find(second.token)).toMatchObject({ accountId: added.accountId });

      const stored = await all();
      // To see that the text has what is stored.
      expect(stored).toContain('ann@example.org');
      expect(stored).toContain('$argon2id$v=19$m=65536,t=3,p=1$');
      expect(stored).toContain('unknown-address');
      const tokens = [first.token.reveal(), second.token.reveal()];
      for (const secret of ['marker', '192.0.2.77', ...tokens]) {
        expect(stored).not.toContain(secret);
        expect(logger.contains(secret)).toBe(false);
      }
    });
  }, 60_000);
});

describe('[local-accounts] a damaged value', () => {
  const damaged = async (
    statement: string,
    look: (database: TestDatabase) => Promise<unknown>,
  ): Promise<unknown> => {
    let outcome: unknown;
    await withDatabase(openTestSqlite, async (database) => {
      await createAccountRepository(database, APP.clock).addLocal(
        local(ann, { role: 'admin' }),
        entry(),
      );
      await createSessionRepository(database, APP.clock).add(session('a', ann), entry());
      // As a disk or another program could, which do not care about the rules of the table.
      await run(database, 'pragma ignore_check_constraints = 1');
      await run(database, statement);
      outcome = await look(database).catch((error: unknown) => error);
    });
    return outcome;
  };

  it.each([
    [`update session set started_at = 'marker'`, 'session.started_at'],
    [`update session set last_seen_at = 'marker'`, 'session.last_seen_at'],
    [`update session set last_seen_at = 9000000000000000`, 'session.last_seen_at'],
    [`update session set method = 'marker'`, 'session.method'],
    [`update session set answered_at = 'marker'`, 'session.answered_at'],
    [`update session set asked_at = 9000000000000000`, 'session.asked_at'],
    [
      `update session set encrypted_refresh_token = cast('marker' as blob)`,
      'session.encrypted_refresh_token',
    ],
    [`update account set role = 'marker'`, 'account.role'],
  ])('makes a session nobody’s: %s', async (statement, place) => {
    const error = await damaged(statement, (database) =>
      createSessionRepository(database, APP.clock).find('a'),
    );
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', place });
    expect(String(error)).not.toContain('marker');
  });

  it('of a password is an error that names the place', async () => {
    const error = await damaged(
      `update local_login set password_hash = cast('marker' as blob)`,
      (database) => createAccountRepository(database, APP.clock).findLogin('ann@example.org'),
    );
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', place: 'local_login.password_hash' });
  });

  it.each(['Active', 'marker', ''])('of the status keeps the account out: "%s"', async (status) => {
    await damaged(`update account set status = '${status}'`, async (database) => {
      const accounts = createAccountRepository(database, APP.clock);
      const sessions = createSessionRepository(database, APP.clock);
      expect(await accounts.find(ann)).toMatchObject({ status: 'disabled' });
      expect(await accounts.hasLocalAdmin()).toBe(false);
      expect(await sessions.find('a')).toBeUndefined();
      expect(await sessions.add(session('b', ann), entry())).toBe(false);
    }).then((failure) => {
      expect(failure).toBeUndefined();
    });
  });

  it('[admin-role] of the status is repaired when an admin enables the account', async () => {
    const failure = await damaged(`update account set status = 'marker'`, async (database) => {
      const accounts = createAccountRepository(database, APP.clock);
      expect(await accounts.enable(ann, entry())).toBe('changed');
      expect(await accounts.find(ann)).toMatchObject({ status: 'active' });
    });
    expect(failure).toBeUndefined();
  });

  it('of the role gives no right', async () => {
    const found = await damaged(`update account set role = 'Admin'`, (database) =>
      createAccountRepository(database, APP.clock).find(ann),
    );
    expect(found).toMatchObject({ role: 'user' });
  });
});

describe.each(testDatabases())('[sessions] a session in %s that was left behind', (_name, open) => {
  // Disabling ends all sessions, so this is the second lock on the same door.
  it('is nobody’s while the account is disabled, and removes nothing', async () => {
    await withDatabase(open, async (database) => {
      await createAccountRepository(database, APP.clock).addLocal(local(ann), entry());
      const sessions = createSessionRepository(database, APP.clock);
      await sessions.add(session('a', ann), entry());
      await run(database, `update account set status = 'disabled'`);
      expect(await sessions.find('a')).toBeUndefined();
      await run(database, `update account set status = 'active'`);
      expect(await sessions.find('a')).toMatchObject({ accountId: ann });
    });
  });
});

it.each(['started_at', 'last_seen_at', 'answered_at', 'asked_at'])(
  '[sessions] a session in Postgres with a time that never comes (%s) is nobody’s',
  async (column) => {
    const client = await emptyPostgres();
    const database = await preparePostgres(connectPglite(client), APP);
    await createAccountRepository(database, APP.clock).addLocal(local(ann), entry());
    const sessions = createSessionRepository(database, APP.clock);
    for (const time of ['infinity', '-infinity']) {
      await sessions.add(session(time, ann), entry());
      await client.query(`update session set ${column} = '${time}' where token_hash = '${time}'`);
      await expect(sessions.find(time)).rejects.toMatchObject({
        code: 'UNREADABLE_VALUE',
        place: `session.${column}`,
      });
    }
  },
);

describe.each(testDatabases())(
  '[isolation-rule-3] the people of an account in %s',
  (_name, open) => {
    it('stay the same when it gets other ways to sign in, or loses them', async () => {
      await withDatabase(open, async (database) => {
        const { db, schema, accessRepository } = database;
        const person = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
        await seedPeople(database, [[person, ann]]);
        await db.insert(schema.account).values({
          id: ben,
          displayName: 'Ben Example',
          email: `${ann}@example.org`,
          role: 'user',
          status: 'active',
          createdAt: START,
          updatedAt: START,
        });
        const access = new AccessService(accessRepository);
        const whoMayView = async (): Promise<readonly boolean[]> =>
          Promise.all(
            [ann, ben].map(async (accountId) => {
              const decision = await access.authorise({ accountId, role: 'user' }, person, 'view');
              return decision.allowed;
            }),
          );
        const people = await db.select().from(schema.person);
        const unchanged = async (): Promise<void> => {
          expect(await whoMayView()).toEqual([true, false]);
          expect(await db.select().from(schema.person)).toEqual(people);
        };
        await unchanged();

        const identity = (subject: string, accountId: typeof ann, issuer: string) => ({
          id: subject,
          accountId,
          issuer,
          subject,
          // The address of the other one. It never says whose account it is.
          emailAtLogin: `${ann}@example.org`,
          emailVerified: true,
        });
        await db
          .insert(schema.identity)
          .values([
            identity('one', ann, 'https://one.example.org'),
            identity('two', ann, 'https://two.example.org'),
            identity('three', ben, 'https://one.example.org'),
          ]);
        await unchanged();
        await db.insert(schema.localLogin).values({
          accountId: ann,
          loginName: 'ann@example.org',
          passwordHash: 'any',
        });
        await unchanged();
        await db.delete(schema.identity).where(eq(schema.identity.id, 'one'));
        await db.update(schema.identity).set({ subject: 'four' });
        await unchanged();
        await db.delete(schema.identity);
        await db.delete(schema.localLogin);
        await unchanged();
      });
    });

    it('keep it from being deleted, and its login and sessions go with it otherwise', async () => {
      await withDatabase(open, async (database) => {
        const { db, schema } = database;
        const accounts = createAccountRepository(database, APP.clock);
        const sessions = createSessionRepository(database, APP.clock);
        await accounts.addLocal(local(ben), entry());
        await sessions.add(session('b', ben), entry());
        await db.delete(schema.account).where(eq(schema.account.id, ben));
        expect(await db.select().from(schema.localLogin)).toEqual([]);
        expect(await db.select().from(schema.session)).toEqual([]);
      });
    });
  },
);

describe.each(['sqlite', 'postgres'] as const)('[account-link] on %s', (dialect) => {
  const open = async (): Promise<TestDatabase> =>
    dialect === 'sqlite'
      ? openTestSqlite()
      : ((await preparePostgres(
          connectPglite(await emptyPostgres()),
          APP,
        )) as unknown as TestDatabase);
  const [at, yes] = dialect === 'sqlite' ? ['1798506002345', '1'] : [`'2026-12-29'`, 'true'];
  const proven = { accountId: ann, passwordHash: 'hash-of-ann' };
  const { person } = new FakeServiceAuthProvider();

  it('requests, people, mailboxes and sharing stay as they are when an account is connected and disconnected', async () => {
    await withDatabase(open, async (database) => {
      const accounts = createAccountRepository(database, APP.clock);
      await accounts.addLocal(local(ann, { role: 'admin' }), entry());
      await accounts.addLocal(local(ben), entry());
      for (const statement of [
        ...(['p', 'q'] as const).map(
          (id, index) => `insert into person
            (id, owner_account_id, display_name, review_mode, status, city)
            values ('${id}', '${[ann, ben][index] ?? ''}', 'Pat Example', 'every_batch', 'active', 'Oslo')`,
        ),
        // One of them is shared with somebody, and the other one by somebody.
        `insert into person_access (person_id, account_id, rights) values
          ('p', '${ben}', 'manage'), ('q', '${ann}', 'view')`,
        `insert into person_permission (person_id, account_id, permission) values
          ('q', '${ann}', 'read_replies')`,
        `insert into mail_connection (id, person_id, kind, settings, encrypted_secret)
          values ('m', 'p', 'smtp', '{"host":"mail.example.org"}', 'sealed')`,
        `insert into notification_channel
          (id, account_id, kind, settings, enabled, event_filters)
          values ('c', '${ann}', 'ntfy', '{}', ${yes}, '[]')`,
        `insert into request_view (person_id, request_ref, broker_name, state, sent_at)
          values ('p', 'req-00000001', 'Synthetic Broker', 'sent', ${at})`,
      ]) {
        await run(database, statement);
      }
      const names = Object.values(database.schema).map((table) => getTableName(table));
      const everything = async (): Promise<Record<string, unknown>> => {
        const tables: Record<string, unknown> = {};
        for (const name of names) tables[name] = await run(database, `select * from ${name}`);
        return tables;
      };
      const before = await everything();
      expect(before).toMatchObject({ request_view: [{}], mail_connection: [{}], person: [{}, {}] });

      const service = serviceAccountsOn(
        createServiceAccountRepository(database, APP.clock),
        {},
        { password: true, service: SERVICE },
      );
      const connected = await service.connect(person, proven, { withoutAdminRight: false });
      expect(connected).toEqual({ ok: true });
      const between = await everything();
      expect(await service.accountFor(person)).toEqual({ ok: true, accountId: ann });
      expect(await service.disconnect(proven)).toBe('disconnected');
      const after = await everything();

      const without = (tables: Record<string, unknown>, ...changed: readonly string[]) =>
        Object.fromEntries(Object.entries(tables).filter(([name]) => !changed.includes(name)));
      expect(without(between, 'identity', 'audit_event')).toEqual(
        without(before, 'identity', 'audit_event'),
      );
      expect(without(after, 'disconnected_identity', 'audit_event')).toEqual(
        without(before, 'disconnected_identity', 'audit_event'),
      );
      // What is kept about it is who it was there, and no address.
      expect(after['disconnected_identity']).toEqual([
        { issuer: SERVICE, subject: person.subject, account_id: ann },
      ]);
      expect(after['audit_event']).toHaveLength(4);
      expect(JSON.stringify(after)).not.toContain(person.email);
    });
  });

  it('whom somebody has disconnected is forgotten together with the account', async () => {
    await withDatabase(open, async (database) => {
      await createAccountRepository(database, APP.clock).addLocal(local(ann), entry());
      const service = serviceAccountsOn(
        createServiceAccountRepository(database, APP.clock),
        {},
        { password: true, service: SERVICE },
      );
      await service.connect(person, proven, { withoutAdminRight: false });
      await service.disconnect(proven);
      expect(await service.accountFor(person)).toMatchObject({ reason: 'was-disconnected' });
      await run(database, `delete from account where id = '${ann}'`);
      expect(await service.accountFor(person)).toMatchObject({ ok: true });
    });
  });
});

const { entries: shipped } = await readJournal(migrationsFolderFor('sqlite'));

describe.each(['sqlite', 'postgres'] as const)('[migrations] accounts on %s', (dialect) => {
  /** Opens the same database again and again, with the migrations of any version. */
  async function withUpgrades(
    use: (migrations: string, open: () => Promise<TestDatabase>) => Promise<void>,
  ): Promise<void> {
    await withTempFolder(async (folder) => {
      const migrationsFolder = join(folder, 'migrations');
      await cp(migrationsFolderFor(dialect), migrationsFolder, { recursive: true });
      const options = { ...APP, migrationsFolder };
      if (dialect === 'sqlite') {
        const path = join(folder, 'unlisted.db');
        await use(migrationsFolder, () => openSqlite({ ...options, path }));
        return;
      }
      const client = await emptyPostgres();
      const backup = (): Promise<void> => Promise.resolve();
      const prepare = (): ReturnType<typeof preparePostgres> =>
        preparePostgres(connectPglite(client), { ...options, backup });
      await use(migrationsFolder, prepare as unknown as () => Promise<TestDatabase>);
    });
  }
  const time: Readonly<Record<Dialect, string>> = {
    sqlite: '1798506002345',
    postgres: `'2026-12-29T01:00:02.345Z'`,
  };

  it('[service-sessions] from before the app asked for refresh tokens do not count as given none', async () => {
    await withUpgrades(async (migrations, open) => {
      // The one after it brought the refresh token.
      await keepFirstMigrations(migrations, 19);
      const at = time[dialect];
      await withDatabase(open, async (database) => {
        for (const statement of [
          `insert into account (id, display_name, email, role, status, created_at, updated_at)
            values ('${ann}', 'Ann Example', 'ann@example.org', 'admin', 'active', ${at}, ${at})`,
          `insert into session (token_hash, account_id, method, started_at, last_seen_at)
            values ('old', '${ann}', 'service', ${at}, ${at})`,
        ]) {
          await run(database, statement);
        }
      });
      await cp(migrationsFolderFor(dialect), migrations, { recursive: true });
      await withDatabase(open, async (database) => {
        const later = { now: () => new Date('2026-12-30T01:00:00.000Z') };
        const sessions = createSessionRepository(database, later);
        expect(await sessions.find('old')).toMatchObject({ method: 'service' });
        expect(await sessions.cameWithoutRefreshToken()).toBe(false);
        await sessions.add({ ...session('new', ann), method: 'service' }, entry());
        expect(await sessions.cameWithoutRefreshToken()).toBe(true);
      });
    });
  });

  it.each(shipped.map((_, index) => index + 1))(
    'from version %i stay as they were with their people, and can sign in after the upgrade',
    async (version) => {
      await withUpgrades(async (migrations, open) => {
        await keepFirstMigrations(migrations, version);
        const read = async (database: TestDatabase): Promise<unknown> => [
          await run(
            database,
            `select id, display_name, email, role, status, created_at, updated_at
              from account order by id`,
          ),
          await run(database, 'select id, owner_account_id, display_name from person'),
          await run(
            database,
            'select id, account_id, issuer, subject, email_at_login, email_verified from identity',
          ),
        ];
        let before: unknown;
        await withDatabase(open, async (database) => {
          const at = time[dialect];
          const yes = dialect === 'sqlite' ? '1' : 'true';
          // Until this version, an identity belonged to a stored sign-in service.
          const [providerId, sso] = version <= 16 ? ['provider_id,', `'sso',`] : ['', ''];
          for (const statement of [
            `insert into account (id, display_name, email, role, status, created_at, updated_at)
              values ('${ann}', 'Ann Example', 'ann@example.org', 'admin', 'active', ${at}, ${at})`,
            `insert into person (id, owner_account_id, display_name, review_mode, status)
              values ('p', '${ann}', 'Pat Example', 'every_batch', 'active')`,
            `insert into auth_provider (id, kind, config, enabled, allowed_email_domains, group_rules)
              values ('sso', 'oidc', '{}', ${yes}, '[]', '{}')`,
            `insert into identity
              (id, account_id, ${providerId} issuer, subject, email_at_login, email_verified)
              values ('i', '${ann}', ${sso} 'https://one.example.org', 's', 'a@example.org', ${yes})`,
          ]) {
            await run(database, statement);
          }
          before = await read(database);
        });
        await cp(migrationsFolderFor(dialect), migrations, { recursive: true });
        await withDatabase(open, async (database) => {
          expect(await read(database)).toEqual(before);
          const accounts = createAccountRepository(database, APP.clock);
          expect(await accounts.find(ann)).toMatchObject({
            // The service gave another address than the one that the account has.
            ...{ role: 'admin', status: 'active', addressKnownBy: 'nobody' },
          });
          // Nobody has a password yet, so the app still asks for its first admin.
          expect(await accounts.hasLocalAdmin()).toBe(false);
          const first = local(ben, { role: 'admin' });
          expect(await accounts.addFirstAdmin(first, entry())).toBe('added');
          const sessions = createSessionRepository(database, APP.clock);
          for (const id of [ann, ben]) {
            expect(await sessions.add(session(`of-${id}`, id), entry())).toBe(true);
          }
        });
      });
    },
  );

  /** Accounts as there can be some, and who vouches for the address of each: never more than is known. */
  const KINDS: readonly (readonly [
    string,
    'operator' | 'service' | 'nobody',
    {
      readonly hasPassword?: true;
      /** What the service has said about the address, for one that is connected. */
      readonly service?: 'vouches' | 'does not vouch' | 'vouches for another';
      readonly isDisconnected?: true;
      readonly entries?: readonly string[];
    },
  ])[] = [
    ['with a password', 'operator', { hasPassword: true }],
    [
      'with a password, connected later',
      'operator',
      { hasPassword: true, service: 'does not vouch', entries: ['account-added'] },
    ],
    [
      'with a password, disconnected again',
      'operator',
      { hasPassword: true, isDisconnected: true, entries: ['account-added'] },
    ],
    ['from the service', 'service', { service: 'vouches', entries: ['account-added'] }],
    ['from the service, not confirmed', 'nobody', { service: 'does not vouch' }],
    ['from the service, with another address', 'nobody', { service: 'vouches for another' }],
    ['disconnected, without a password', 'nobody', { isDisconnected: true }],
    ['with no way to sign in', 'nobody', {}],
    [
      'from the service, with a first password',
      'service',
      {
        ...{ hasPassword: true, service: 'vouches' },
        entries: ['account-added', 'first-password-chosen'],
      },
    ],
    [
      'from the service, not confirmed, with a first password',
      'nobody',
      {
        ...{ hasPassword: true, service: 'does not vouch' },
        entries: ['account-added', 'first-password-chosen', 'service-connected'],
      },
    ],
    [
      'from the service, with a first password, disconnected',
      'nobody',
      {
        ...{ hasPassword: true, isDisconnected: true },
        entries: ['account-added', 'first-password-chosen', 'service-disconnected'],
      },
    ],
    [
      'whose old entries are gone, with a newer one from when it was connected again',
      'nobody',
      { hasPassword: true, service: 'does not vouch', entries: ['service-connected'] },
    ],
    [
      'whose old entries are gone, and the service vouches',
      'service',
      { hasPassword: true, service: 'vouches' },
    ],
  ];

  it('[links] says for each account who vouches for its address, never more than is known', async () => {
    await withUpgrades(async (migrations, open) => {
      await keepFirstMigrations(migrations, 25);
      const at = time[dialect];
      const idOfKind = (index: number): string =>
        `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
      await withDatabase(open, async (database) => {
        const yes = dialect === 'sqlite' ? '1' : 'true';
        const no = dialect === 'sqlite' ? '0' : 'false';
        for (const [index, [, , kind]] of KINDS.entries()) {
          const id = idOfKind(index);
          const email = `${String(index)}@example.org`;
          const statements = [
            `insert into account (id, display_name, email, role, status, created_at, updated_at)
              values ('${id}', 'Somebody', '${email}', 'user', 'active', ${at}, ${at})`,
          ];
          if (kind.hasPassword) {
            statements.push(`insert into local_login (account_id, login_name, password_hash)
              values ('${id}', '${email}', 'made-up')`);
          }
          if (kind.service !== undefined) {
            const there = kind.service === 'vouches for another' ? `new.${email}` : email;
            statements.push(`insert into identity
              (id, account_id, issuer, subject, email_at_login, email_verified)
              values ('i${id}', '${id}', 'https://one.example.org', '${id}', '${there}',
                ${kind.service === 'does not vouch' ? no : yes})`);
          }
          if (kind.isDisconnected) {
            statements.push(`insert into disconnected_identity (issuer, subject, account_id)
              values ('https://one.example.org', '${id}', '${id}')`);
          }
          for (const action of kind.entries ?? []) {
            statements.push(`insert into audit_event (id, action, details, occurred_at)
              values ('${action}-${id}', '${action}', '{"account":"${id}"}', ${at})`);
          }
          for (const statement of statements) await run(database, statement);
        }
        // What a disk has damaged does not stop the start of the app.
        if (dialect === 'sqlite') {
          await run(
            database,
            `insert into audit_event (id, action, details, occurred_at)
              values ('damaged', 'account-added', 'no JSON', ${at})`,
          );
        }
      });
      await cp(migrationsFolderFor(dialect), migrations, { recursive: true });
      await withDatabase(open, async (database) => {
        const accounts = createAccountRepository(database, APP.clock);
        const known: unknown[] = [];
        for (const [index, [what]] of KINDS.entries()) {
          const account = await accounts.find(asAccountId(idOfKind(index)));
          known.push([what, account?.addressKnownBy]);
        }
        expect(known).toEqual(KINDS.map(([what, by]) => [what, by]));
      });
    });
  });
});
