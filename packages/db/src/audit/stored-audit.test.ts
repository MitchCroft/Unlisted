import { cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import { preparePostgres } from '../postgres.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  SEVERAL_DATABASES,
  addMigration,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  ownWords,
  readJournal,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { readAll } from './audit-pages-contract.js';
import { ann, ben, entry, idOf, owner } from './audit-repository-contract.js';
import { createAuditRepository } from './index.js';
import { acceptedChanges, insertEntry, makeAnew, run, type TestDatabase } from './test-support.js';

/** What the database itself refuses, whatever part of the app asks. */

const { entries: shipped } = await readJournal(migrationsFolderFor('sqlite'));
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

it('[audit-trail] an entry can go for another one in its row of SQLite, as when it is removed', async () => {
  await withDatabase(openTestSqlite, async (database) => {
    await run(database, insertEntry('sqlite', 'one'));
    await run(
      database,
      `insert or replace into audit_event (rowid, id, action, details, occurred_at)
        select rowid, 'two', 'other', '{}', occurred_at from audit_event`,
    );
    // So nothing ever says something else about the same entry.
    expect(await run(database, 'select id from audit_event')).toEqual([{ id: 'two' }]);
  });
});

/** What the app cannot have written. The marker stands for something personal. */
const DAMAGE: Readonly<Record<Dialect, readonly (readonly [string, string])[]>> = {
  sqlite: [
    ['id', `cast('marker' as blob)`],
    ['account_id', `cast('marker' as blob)`],
    ['action', `cast('marker' as blob)`],
    ['details', `'{"marker'`],
    ['details', `cast('{"marker":1}' as blob)`],
    ['details', `'["marker"]'`],
    ['details', `'"marker"'`],
    ['details', `'null'`],
    ['details', `'{"marker":{"marker":1}}'`],
    ['occurred_at', `'marker'`],
    ['occurred_at', '9000000000000000'],
    ['occurred_at', '-9000000000000000'],
  ],
  postgres: [
    ['details', `'["marker"]'`],
    ['details', `'"marker"'`],
    ['details', `'null'`],
    ['details', `'{"marker":{"marker":1}}'`],
    ['occurred_at', `'infinity'`],
    ['occurred_at', `'-infinity'`],
  ],
};

describe.each(testDatabases())('[audit-trail] a damaged entry in %s', (name, open) => {
  const dialect: Dialect = name === 'SQLite' ? 'sqlite' : 'postgres';
  it.each(DAMAGE[dialect])('is named and hides no other: %s is %s', async (column, value) => {
    await withDatabase(open, async (database) => {
      const repository = createAuditRepository(database, APP.clock);
      const good = {
        id: `'one'`,
        person_id: `'${ann}'`,
        account_id: 'null',
        action: `'login'`,
        details: `'{}'`,
        occurred_at: dialect === 'sqlite' ? '1798506002345' : `'2026-12-29T01:00:02.345Z'`,
      };
      const values = Object.values({ ...good, [column]: value }).join(', ');
      await run(
        database,
        `insert into audit_event (${Object.keys(good).join(', ')}) values (${values})`,
      );
      // Nobody can tell from it how late it is, or how old it is.
      expect(await repository.removeOlderThan(7)).toBe(0);
      await repository.add(entry('two'));
      const { entries, damaged } = await repository.list(ann);
      expect(entries.map(({ id }) => id)).toEqual([idOf('two')]);
      const id = column === 'id' ? undefined : 'one';
      expect(damaged).toEqual([{ id, place: `audit_event.${column}` }]);
    });
  });
});

describe.each(testDatabases())('[audit-trail] a damaged entry on a page from %s', (name, open) => {
  const dialect: Dialect = name === 'SQLite' ? 'sqlite' : 'postgres';
  const [earlier, later] =
    dialect === 'sqlite'
      ? ['1798506002345', '1798506002347']
      : [`'2026-12-29T01:00:02.345Z'`, `'2026-12-29T01:00:02.347Z'`];
  const good = {
    id: `'damaged'`,
    person_id: `'${ann}'`,
    account_id: `'${owner}'`,
    action: `'login'`,
    details: `'{}'`,
    occurred_at: dialect === 'sqlite' ? '1798506002346' : `'2026-12-29T01:00:02.346Z'`,
  };
  const insert = async (database: TestDatabase, values: object): Promise<void> => {
    const row = { ...good, ...values };
    await run(
      database,
      `insert into audit_event (${Object.keys(row).join(', ')})
        values (${Object.values(row).join(', ')})`,
    );
  };

  it.each(DAMAGE[dialect])(
    'hides no other on the pages before and after it: %s is %s',
    async (column, value) => {
      await withDatabase(open, async (database) => {
        const repository = createAuditRepository(database, APP.clock);
        for (const person_id of [good.person_id, 'null']) {
          const place = person_id === 'null' ? 'own' : 'ann';
          await insert(database, { person_id, id: `'${place}-1'`, occurred_at: earlier });
          await insert(database, { person_id, id: `'${place}-3'`, occurred_at: later });
          // The id is different for each, because no two entries have the same one.
          const id = column === 'id' ? `cast('${place}' as blob)` : `'${place}-2'`;
          await insert(database, { person_id, [column]: value, id });
        }
        for (const [whose, place] of [
          [{ person: ann }, 'ann'],
          [{ account: owner }, 'own'],
        ] as const) {
          for (const limit of [1, 2, 3, 50]) {
            const lines = (await readAll(repository, whose, limit)).flatMap((page) => page.lines);
            const read = lines.flatMap((line) => (line.kind === 'entry' ? [line.entry.id] : []));
            expect(read).toEqual([`${place}-3`, `${place}-1`]);
            // Whose it is cannot be told when that is what is damaged.
            const isNamed = !(column === 'account_id' && place === 'own');
            expect(lines.flatMap((line) => (line.kind === 'damaged' ? [line.damage] : []))).toEqual(
              isNamed
                ? [
                    {
                      id: column === 'id' ? undefined : `${place}-2`,
                      place: `audit_event.${column}`,
                    },
                  ]
                : [],
            );
          }
        }
      });
    },
  );

  it('hides no other when it is from another version of the app', async () => {
    await withDatabase(open, async (database) => {
      const repository = createAuditRepository(database, APP.clock);
      await insert(database, { id: `'one'`, person_id: 'null' });
      const details = `'{"account":"${owner}","later":"word"}'`;
      await insert(database, {
        id: `'two'`,
        person_id: 'null',
        account_id: 'null',
        details,
        action: `'later'`,
      });
      const page = await repository.page({ account: owner }, 50);
      expect(page?.lines).toMatchObject([
        { kind: 'entry', entry: { id: 'two', action: 'later' } },
        { kind: 'entry', entry: { id: 'one', action: 'login' } },
      ]);
    });
  });

  it.each([
    `'{"times":"12"}'`,
    `'{"times":-12}'`,
    `'{"times":1.5}'`,
    `'{"times":null}'`,
    `'{}'`,
    `'[12]'`,
    `'12'`,
  ])(
    'is counted apart when it does not say how often signing in was refused: %s',
    async (details) => {
      await withDatabase(open, async (database) => {
        const repository = createAuditRepository(database, APP.clock);
        const refused = { action: `'login-refused'`, person_id: 'null', account_id: 'null' };
        await insert(database, { ...refused, id: `'one'`, details: `'{"times":4}'` });
        await insert(database, { ...refused, id: `'two'`, details });
        expect(await repository.countRefusedSignIns()).toEqual({ times: 4, damaged: 1 });
      });
    },
  );
});

describe.each(testDatabases())('[audit-trail] a stored entry in %s', (_name, open) => {
  it('cannot be changed, replaced or removed together with all others', async () => {
    await withDatabase(open, async (database) => {
      await run(database, insertEntry(database.dialect, 'one'));
      await run(database, insertEntry(database.dialect, 'two'));
      expect(await acceptedChanges(database)).toEqual([]);
    });
  });

  it('is refused in the words of the database, without what is stored', async () => {
    await withDatabase(open, async (database) => {
      const { db, schema, dialect } = database;
      await createAuditRepository(database, APP.clock).add(entry('one'));
      const change = async (): Promise<unknown> => {
        await db.update(schema.auditEvent).set({ action: 'marker' });
        return undefined;
      };
      const error: unknown = await change().catch((thrown: unknown) => thrown);
      const code = (dialect as Dialect) === 'sqlite' ? 'SQLITE_CONSTRAINT_TRIGGER' : 'P0001';
      expect(error).toMatchObject({ code });
      expect(String(error)).toContain('audit_event');
      expect(String(error)).not.toMatch(/marker|batch-approved/);
    });
  });

  it('can be removed, also when it is not old', async () => {
    await withDatabase(open, async (database) => {
      const { db, schema } = database;
      await run(database, insertEntry(database.dialect, 'one'));
      await run(database, insertEntry(database.dialect, 'two'));
      await db.delete(schema.auditEvent).where(eq(schema.auditEvent.id, 'one'));
      expect(await run(database, 'select id from audit_event')).toEqual([{ id: 'two' }]);
    });
  });

  it('stays as it is when the person and the account that it names are deleted', async () => {
    await withDatabase(open, async (database) => {
      const { db, schema, dialect } = database;
      await seedPeople(database, [
        [ann, owner],
        [ben, owner],
      ]);
      const repository = createAuditRepository(database, APP.clock);
      await repository.add(entry('one'));
      const before = await repository.list(ann);
      await db.delete(schema.person);
      await db.delete(schema.account);
      expect(await repository.list(ann)).toEqual(before);
      expect(before.entries).toMatchObject([{ personId: ann, accountId: owner }]);
      // Nothing points from an entry to another table, so nothing there can ever change it.
      const keys =
        (dialect as Dialect) === 'sqlite'
          ? `select * from pragma_foreign_key_list('audit_event')`
          : `select conname from pg_constraint
              where conrelid = 'audit_event'::regclass and contype = 'f'`;
      expect(await run(database, keys)).toEqual([]);
    });
  });
});

/** Opens the same database again and again, with the migrations of any version. */
async function withUpgrades(
  dialect: Dialect,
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

describe.each(['sqlite', 'postgres'] as const)('[migrations] audit entries on %s', (dialect) => {
  it.each(shipped.map((_, index) => index + 1))(
    'from version %i stay as they were, and cannot be changed after the upgrade',
    SEVERAL_DATABASES,
    async (version) => {
      await withUpgrades(dialect, async (migrations, open) => {
        await keepFirstMigrations(migrations, version);
        const read = `select * from audit_event`;
        let before: unknown[] = [];
        await withDatabase(open, async (database) => {
          await run(database, insertEntry(dialect));
          before = await run(database, read);
        });
        await cp(migrationsFolderFor(dialect), migrations, { recursive: true });
        await withDatabase(open, async (database) => {
          expect(await run(database, read)).toEqual(before);
          expect(before).toHaveLength(1);
          expect(await acceptedChanges(database)).toEqual([]);
          await run(database, 'delete from audit_event');
          expect(await run(database, read)).toEqual([]);
        });
      });
    },
  );

  it('are protected no more after an upgrade makes the table anew, and the check above says so', async () => {
    await withUpgrades(dialect, async (migrations, open) => {
      await addMigration(migrations, 'later', makeAnew(dialect));
      await withDatabase(open, async (database) => {
        await run(database, insertEntry(dialect));
        expect(await acceptedChanges(database)).toContain(
          `update audit_event set action = 'other'`,
        );
      });
    });
  });

  it('are protected again when that upgrade makes the triggers again', async () => {
    await withUpgrades(dialect, async (migrations, open) => {
      const { tag } = shipped.find((each) => each.tag.endsWith('audit_event_not_changed')) ?? {};
      const text = await readFile(join(migrations, `${tag ?? 'missing'}.sql`), 'utf8');
      const triggers = text
        .split('--> statement-breakpoint')
        .filter((statement) => /^(?:CREATE TRIGGER|ALTER TABLE)/m.test(statement));
      await addMigration(migrations, 'later', [...makeAnew(dialect), ...triggers]);
      await withDatabase(open, async (database) => {
        await run(database, insertEntry(dialect));
        expect(await acceptedChanges(database)).toEqual([]);
      });
    });
  });
});

describe('[audit-trail] what Postgres says', () => {
  const backup = (): Promise<void> => Promise.resolve();

  it('is true: an entry cannot be changed, and only TRUNCATE is refused for all of them', async () => {
    const client = await emptyPostgres();
    const database = await preparePostgres(connectPglite(client), APP);
    await run(database as unknown as TestDatabase, insertEntry('postgres'));
    // To the driver itself, because the app shows no words of the server.
    for (const change of [`update audit_event set action = 'other'`, 'truncate audit_event']) {
      await expect(client.query(change)).rejects.toThrow(
        'An audit entry cannot be changed, and TRUNCATE is refused for this table',
      );
    }
    await client.query('delete from audit_event');
    expect((await client.query('select * from audit_event')).rows).toEqual([]);
  });

  it('names the step of the upgrade that its user may not do, and not a remark in it', async () => {
    await withTempFolder(async (folder) => {
      const before = shipped.findIndex(({ tag }) => tag.endsWith('audit_event_not_changed'));
      // Up to this step and no further: a later one that makes a table is refused before anything runs.
      const [older, newer] = [join(folder, 'older'), join(folder, 'newer')];
      for (const [each, count] of [
        [older, before],
        [newer, before + 1],
      ] as const) {
        await cp(migrationsFolderFor('postgres'), each, { recursive: true });
        await keepFirstMigrations(each, count);
      }
      const client = await emptyPostgres();
      const [{ name = '' } = {}] = (
        await client.query<{ name?: string }>('select current_database() as name')
      ).rows;
      await client.exec(`
        CREATE ROLE ordinary;
        GRANT CREATE ON DATABASE "${name}" TO ordinary;
        GRANT USAGE, CREATE ON SCHEMA public TO ordinary;
        SET ROLE ordinary;
      `);
      try {
        await preparePostgres(connectPglite(client), { ...APP, migrationsFolder: older });
        await client.exec(`
          RESET ROLE;
          REVOKE CREATE ON SCHEMA public FROM ordinary;
          SET ROLE ordinary;
        `);
        const options = { ...APP, backup, migrationsFolder: newer };
        const start = preparePostgres(connectPglite(client), options);
        await expect(start).rejects.toMatchObject(
          ownWords('START-18', 'It was refused at: CREATE FUNCTION audit_event_not_changed()'),
        );
      } finally {
        await client.exec('RESET ROLE');
      }
    });
  });

  it('would name each other step of it too', async () => {
    const file = shipped.find(({ tag }) => tag.endsWith('audit_event_not_changed'))?.tag ?? '';
    const text = await readFile(join(migrationsFolderFor('postgres'), `${file}.sql`), 'utf8');
    const steps = text.split('--> statement-breakpoint').map((step) => step.trim());
    expect(steps.filter((step) => !/^(?:CREATE|ALTER) /.test(step))).toEqual([]);
  });
});
