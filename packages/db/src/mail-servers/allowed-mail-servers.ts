import { isSameServer, isUsedBy, readAllowable } from '@unlisted/core';
import type { MailServerInUse, MailServerList, MailServerListRepository } from '@unlisted/core';
import { and, asc, eq, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { PostgresDatabase } from '../postgres.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

type TakenBack = Awaited<ReturnType<MailServerListRepository['takeBack']>>;

/** SQLite stores any type of value in any column, so the columns are read as they are. */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;

const sqliteColumns = {
  id: sqliteSchema.allowedMailServer.id,
  host: asStored(sqliteSchema.allowedMailServer.host),
  port: asStored(sqliteSchema.allowedMailServer.port),
  use: asStored(sqliteSchema.allowedMailServer.use),
};
const sqliteSettings = { settings: asStored(sqliteSchema.mailConnection.settings) };

export class SqliteAllowedMailServers implements MailServerListRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof sqliteSchema>) {}

  async isAllowed(server: MailServerInUse): Promise<boolean> {
    const { allowedMailServer: table } = sqliteSchema;
    const rows = await this.db.select(sqliteColumns).from(table).where(eq(table.host, server.host));
    return allows(rows, server);
  }

  async list(): Promise<MailServerList> {
    const { allowedMailServer: table, mailConnection } = sqliteSchema;
    const rows = await this.db.select(sqliteColumns).from(table).orderBy(asc(table.id));
    return toList(rows, await this.db.select(sqliteSettings).from(mailConnection));
  }

  async add({ host, port, use }: MailServerInUse): Promise<number | undefined> {
    const { allowedMailServer: table } = sqliteSchema;
    const [added] = await this.db
      .insert(table)
      .values({ host, port, use })
      .onConflictDoNothing()
      .returning({ id: table.id });
    return added?.id;
  }

  async takeBack(number: number, mailboxes: number): Promise<TakenBack> {
    const { allowedMailServer: table, mailConnection } = sqliteSchema;
    // At once in this process, and no other one writes in between.
    return Promise.resolve().then(() =>
      this.db.transaction(
        (tx) => {
          const its = eq(table.id, number);
          const row = tx.select(sqliteColumns).from(table).where(its).get();
          if (row === undefined) return undefined;
          const now = countOf(row, tx.select(sqliteSettings).from(mailConnection).all());
          if (now === mailboxes) tx.delete(table).where(its).run();
          return { taken: now === mailboxes, mailboxes: now };
        },
        { behavior: 'immediate' },
      ),
    );
  }
}

export class PostgresAllowedMailServers implements MailServerListRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async isAllowed(server: MailServerInUse): Promise<boolean> {
    const { allowedMailServer: table } = postgresSchema;
    const { host, port, use } = server;
    const its = and(eq(table.host, host), eq(table.port, port), eq(table.use, use));
    return allows(await this.db.select().from(table).where(its), server);
  }

  async list(): Promise<MailServerList> {
    const { allowedMailServer: table, mailConnection } = postgresSchema;
    const rows = await this.db.select().from(table).orderBy(asc(table.id));
    const settings = { settings: mailConnection.settings };
    return toList(rows, await this.db.select(settings).from(mailConnection));
  }

  async add({ host, port, use }: MailServerInUse): Promise<number | undefined> {
    const { allowedMailServer: table } = postgresSchema;
    const [added] = await this.db
      .insert(table)
      .values({ host, port, use })
      .onConflictDoNothing()
      .returning({ id: table.id });
    return added?.id;
  }

  async takeBack(number: number, mailboxes: number): Promise<TakenBack> {
    const { allowedMailServer: table, mailConnection } = postgresSchema;
    return this.db.transaction(
      async (tx) => {
        const its = eq(table.id, number);
        // Two admins at once: the second one waits, and then finds that it is gone.
        const [row] = await tx.select().from(table).where(its).for('update');
        if (row === undefined) return undefined;
        const settings = { settings: mailConnection.settings };
        const now = countOf(row, await tx.select(settings).from(mailConnection));
        if (now === mailboxes) await tx.delete(table).where(its);
        return { taken: now === mailboxes, mailboxes: now };
      },
      { isolationLevel: 'read committed' },
    );
  }
}

interface Row {
  readonly id: number;
  readonly host: unknown;
  readonly port: unknown;
  readonly use: unknown;
}
interface Mailbox {
  readonly settings: unknown;
}

/** The database has found them by their text alone. What counts is that they can be read. */
const allows = (rows: readonly Row[], server: MailServerInUse): boolean =>
  rows.some((row) => {
    const its = readAllowable(row);
    return its !== undefined && isSameServer(its, server);
  });

function toList(rows: readonly Row[], mailboxes: readonly Mailbox[]): MailServerList {
  const all = rows.map((row) => ({ number: row.id, its: readAllowable(row), row }));
  return {
    servers: all.flatMap(({ number, its, row }) =>
      its === undefined ? [] : [{ number, ...its, mailboxes: countOf(row, mailboxes) }],
    ),
    unreadable: all.flatMap(({ number, its }) => (its === undefined ? [number] : [])),
  };
}

/** Nobody uses one that cannot be read, because it allows nothing. */
function countOf(row: Row, mailboxes: readonly Mailbox[]): number {
  const its = readAllowable(row);
  if (its === undefined) return 0;
  return mailboxes.filter(({ settings }) => isUsedBy(fromJson(settings), its)).length;
}

/** SQLite has the settings as text. One mailbox that is damaged must not hide the whole list. */
function fromJson(settings: unknown): unknown {
  if (typeof settings !== 'string') return settings;
  try {
    return JSON.parse(settings);
  } catch {
    return undefined;
  }
}
