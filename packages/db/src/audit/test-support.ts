import { sql } from 'drizzle-orm';
import type { Dialect } from '../migrations.js';
import type { SqliteAppDatabase } from '../open-database.js';
import type { PostgresDatabase } from '../postgres.js';

/** Helpers for the tests of what the database itself refuses. All data is synthetic. */

/** A database of either kind. They have the same tables, so the SQLite types describe both. */
export type TestDatabase = SqliteAppDatabase;

/** Runs a statement as other code with a connection could, around the repository. */
export async function run({ db, dialect }: TestDatabase, statement: string): Promise<unknown[]> {
  if ((dialect as Dialect) === 'postgres') {
    const answer = await (db as unknown as PostgresDatabase).execute(sql.raw(statement));
    return (answer as { readonly rows: unknown[] }).rows;
  }
  // SQLite gives rows only to a statement that asks for some.
  if (/^\s*select/i.test(statement)) return db.all(sql.raw(statement));
  db.run(sql.raw(statement));
  return [];
}

/** The same from a session that has set its replication role, as programs that copy data into Postgres do. */
async function runAsReplica({ db }: TestDatabase, statement: string): Promise<void> {
  // For this one transaction, so that no later statement gets it.
  await (db as unknown as PostgresDatabase).transaction(async (transaction) => {
    await transaction.execute(sql`set local session_replication_role = replica`);
    await transaction.execute(sql.raw(statement));
  });
}

const COLUMNS = 'id, person_id, account_id, action, details, occurred_at';
const OTHER = `select id, person_id, account_id, 'other', details, occurred_at from audit_event`;

/** The same entry about another person, or about nobody. */
const ABOUT = (person: string): string =>
  `select id, ${person}, account_id, action, details, occurred_at from audit_event`;

/** Every way to make a stored entry say something else, for both databases. */
const CHANGES: readonly string[] = [
  `update audit_event set action = 'other'`,
  `update audit_event set id = 'other'`,
  'update audit_event set person_id = null, account_id = null',
  `update audit_event set details = '{}'`,
  'update audit_event set occurred_at = (select min(applied_at) from database_version)',
  // Also one that would change nothing.
  'update audit_event set action = action',
  `insert into audit_event (${COLUMNS}) ${OTHER}`,
  `insert into audit_event (${COLUMNS}) ${OTHER} where true
    on conflict (id) do update set action = excluded.action`,
];

const CHANGES_IN: Readonly<Record<Dialect, readonly string[]>> = {
  sqlite: [
    `update or ignore audit_event set action = 'other'`,
    `update or replace audit_event set action = 'other'`,
    'update audit_event set rowid = rowid + 1',
    `insert or replace into audit_event (${COLUMNS}) ${OTHER}`,
    `replace into audit_event (${COLUMNS}) ${OTHER}`,
    `insert or ignore into audit_event (${COLUMNS}) ${OTHER}`,
    ...[`'other'`, 'null'].flatMap((person) => [
      `insert or replace into audit_event (${COLUMNS}) ${ABOUT(person)}`,
      `replace into audit_event (${COLUMNS}) ${ABOUT(person)}`,
    ]),
  ],
  postgres: [
    `merge into audit_event using (select 'other' as word) as given on true
      when matched then update set action = word`,
    `with changed as (update audit_event set action = 'other' returning 1) select * from changed`,
    // These remove every entry at once, without a word about how old it is.
    'truncate audit_event',
    'truncate audit_event, event cascade',
  ],
};

const stored = (database: TestDatabase): Promise<unknown[]> =>
  run(database, `select ${COLUMNS} from audit_event order by id`);

/**
 * Tries every way to change the entries that are there. Gives those that the database did not refuse. Each
 * of them is undone, so that the next one finds the same entries.
 */
export async function acceptedChanges(database: TestDatabase): Promise<readonly string[]> {
  const before = JSON.stringify(await stored(database));
  await run(database, `create table audit_copy as select ${COLUMNS} from audit_event`);
  const accepted: string[] = [];
  const dialect = database.dialect as Dialect;
  const changes = [...CHANGES, ...CHANGES_IN[dialect]];
  const tries = changes.map((change) => ({ name: change, attempt: () => run(database, change) }));
  if (dialect === 'postgres') {
    for (const change of changes) {
      const attempt = async (): Promise<unknown[]> => {
        await runAsReplica(database, change);
        return [];
      };
      tries.push({ name: `${change} (as a replica)`, attempt });
    }
  }
  for (const { name, attempt } of tries) {
    const isRefused = await attempt().then(
      () => false,
      () => true,
    );
    const isSame = JSON.stringify(await stored(database)) === before;
    if (isRefused && isSame) continue;
    accepted.push(name);
    await run(database, 'delete from audit_event');
    await run(database, `insert into audit_event (${COLUMNS}) select ${COLUMNS} from audit_copy`);
  }
  await run(database, 'drop table audit_copy');
  return accepted;
}

const TIME: Readonly<Record<Dialect, string>> = {
  sqlite: '1798506002345',
  postgres: `'2026-12-29T01:00:02.345Z'`,
};

/** An entry as every version of the app has had it. */
export const insertEntry = (dialect: Dialect, id = 'one'): string =>
  `insert into audit_event (${COLUMNS})
    values ('${id}', 'ann', 'owner', 'batch-approved', '{"letters":3}', ${TIME[dialect]})`;

/** A later upgrade that makes the table anew, as drizzle-kit does it for SQLite. */
export const makeAnew = (dialect: Dialect): readonly string[] => [
  `create table new_audit_event (
    id text primary key not null, person_id text, account_id text, action text not null,
    details ${dialect === 'sqlite' ? 'text' : 'jsonb'} not null,
    occurred_at ${dialect === 'sqlite' ? 'integer' : 'timestamp (3) with time zone'} not null)`,
  `insert into new_audit_event (${COLUMNS}) select ${COLUMNS} from audit_event`,
  'drop table audit_event',
  'alter table new_audit_event rename to audit_event',
];
